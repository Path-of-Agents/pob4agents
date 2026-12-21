// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { GameDataStore } from "@pob4agents/game-store";
import { alignTrade2MetaItems } from "../src/trade/item_localize.js";
import { localizeTrade2QueryForRealm } from "../src/trade/item_localize_loader.js";
import { pickCurrentSoftcoreLeague } from "../src/trade/meta_store.js";
import { buildBasicSecurableQuery } from "../src/trade/query_builders.js";

describe("Trade2 CN 1.0 dual-source l10n runtime consumers", () => {
  it("selects 瓦尔克拉斯征服者 over permanent/HC CN and TW leagues in pickCurrentSoftcoreLeague", () => {
    const cnLeaguesScrambled = {
      result: [
        { id: "永久", realm: "poe2", text: "永久" },
        { id: "永久（专家）", realm: "poe2", text: "永久（专家）" },
        { id: "瓦尔克拉斯征服者（专家）", realm: "poe2", text: "瓦尔克拉斯征服者（专家）" },
        { id: "瓦尔克拉斯征服者", realm: "poe2", text: "瓦尔克拉斯征服者" },
      ],
    };
    assert.equal(pickCurrentSoftcoreLeague(cnLeaguesScrambled), "瓦尔克拉斯征服者");

    const twLeaguesScrambled = {
      result: [
        { id: "標準模式", realm: "poe2", text: "標準模式" },
        { id: "專家模式 瓦爾克拉斯征服者", realm: "poe2", text: "專家模式 瓦爾克拉斯征服者" },
        { id: "瓦爾克拉斯征服者", realm: "poe2", text: "瓦爾克拉斯征服者" },
      ],
    };
    assert.equal(pickCurrentSoftcoreLeague(twLeaguesScrambled), "瓦爾克拉斯征服者");

    // Permanent-only list falls back cleanly to first entry without crashing
    assert.equal(
      pickCurrentSoftcoreLeague({
        result: [{ id: "永久", realm: "poe2", text: "永久" }],
      }),
      "永久",
    );
  });

  it("localizes real 1.0 Forgemarks, Verisium, Wombgifts, and CN bases bidirectionally while keeping securable lock and TW purity", async () => {
    const pairs: ReadonlyArray<readonly [string, string]> = [
      ["Crimson Iron", "赤红之铁"],
      ["Verisium", "维金"],
      ["Ornate Wombgift", "华丽孕育赠礼"],
      ["Alloy Crossbow", "合金战弩"],
      ["Bladed Trap", "利刃陷阱"],
      // Runes & distilled emotions pruned from static_en_to_cn must still resolve via catalog merge
      ["Ancient Rune of Blades", "利刃之远古符文"],
      ["Atziri's Soul Core of Vitality", "阿兹里的活力灵核"],
      ["Diluted Liquid Greed", "稀释的液化贪婪"],
      ["Liquid Envy", "液化嫉妒"],
      // Pruned Legacy-of-Unique currency items resolve deterministically via zh_to_unique
      ["Legacy of Bramblejack", "刺棘宝甲之遗产"],
    ];

    const patch = new GameDataStore().getWegameCnStatPatch();
    assert.equal(patch.staticEnToCn["Ancient Rune of Blades"], undefined);
    assert.equal(patch.staticEnToCn["Diluted Liquid Greed"], undefined);
    assert.equal(patch.baseEnToCn["Legacy of Bramblejack"], undefined);
    assert.equal(patch.baseEnToCn["Abyss Tablet"], undefined);

    for (const [en, cn] of pairs) {
      const toCn = await localizeTrade2QueryForRealm(buildBasicSecurableQuery({ type: en }), {
        realm: "cn",
        offline: true,
      });
      assert.equal(toCn.query.query.type, cn, `Expected CN localization for ${en}`);
      assert.equal(toCn.query.query.status.option, "securable");
      assert.deepEqual(toCn.warnings, []);

      const toIntl = await localizeTrade2QueryForRealm(buildBasicSecurableQuery({ type: cn }), {
        realm: "intl",
        offline: true,
      });
      assert.equal(toIntl.query.query.type, en, `Expected INTL reverse localization for ${cn}`);
      assert.equal(toIntl.query.query.status.option, "securable");
      assert.deepEqual(toIntl.warnings, []);
    }

    // TW stays strictly unpolluted by CN-only disambiguation overlay
    const twAlloy = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ type: "Alloy Crossbow" }),
      { realm: "tw", offline: true, env: {} },
    );
    assert.equal(twAlloy.query.query.type, "Alloy Crossbow");
    assert.equal(twAlloy.needsLiveMeta, true);

    // P2-3: realm === "intl" reverse lookup works even when base_en_to_cn is present without static_en_to_cn
    const tmpAssets = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-intl-base-only-"));
    try {
      const luaDir = path.join(tmpAssets, "lua");
      const dataDir = path.join(tmpAssets, "data");
      fs.mkdirSync(luaDir, { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(luaDir, "headless_runner.lua"), "-- test sentinel\n", "utf8");
      fs.writeFileSync(path.join(dataDir, "mechanics_facts.json"), "{}", "utf8");
      const writeGz = (name: string, obj: unknown): void => {
        fs.writeFileSync(path.join(dataDir, name), zlib.gzipSync(Buffer.from(JSON.stringify(obj))));
      };
      writeGz("modsview_weights.json.gz", {});
      writeGz("wegame_cn_stat_patch.json.gz", {
        schema_version: 1,
        patch: "1.0.0",
        max_placeholders: 1,
        templates: {},
        zh_to_unique: {},
        base_en_to_cn: { "Decoupled Base": "解耦底材" },
      });
      writeGz("poe2_craft_l10n.json.gz", {
        version: "1.0.0",
        base_to_slug: { "Decoupled Base": "Decoupled_Base" },
        zh_to_base: {},
        zh_stat_templates: {},
      });
      writeGz("poe2_en_bases.json.gz", { "Decoupled Base": "Decoupled_Base" });
      const resIntl = await localizeTrade2QueryForRealm(
        buildBasicSecurableQuery({ type: "解耦底材" }),
        { realm: "intl", offline: true, assetsDir: tmpAssets },
      );
      assert.equal(resIntl.query.query.type, "Decoupled Base");
    } finally {
      fs.rmSync(tmpAssets, { recursive: true, force: true });
    }
  });

  it("prevents duplicate-name unique rows like Grand Spectrum from corrupting base mappings in alignTrade2MetaItems", () => {
    const intlItems = {
      result: [
        {
          id: "jewel",
          entries: [
            { type: "Ruby", name: "Grand Spectrum", flags: { unique: true } },
            { type: "Emerald", name: "Grand Spectrum", flags: { unique: true } },
            { type: "Sapphire", name: "Grand Spectrum", flags: { unique: true } },
            { type: "Diamond", name: "From Nothing", flags: { unique: true } },
          ],
        },
      ],
    };
    const cnItems = {
      result: [
        {
          id: "jewel",
          entries: [
            { type: "蓝玉", name: "聚光之石", flags: { unique: true } },
            { type: "红玉", name: "聚光之石", flags: { unique: true } },
            { type: "翡翠", name: "聚光之石", flags: { unique: true } },
            { type: "宝钻", name: "无根之源", flags: { unique: true } },
          ],
        },
      ],
    };

    const aligned = alignTrade2MetaItems(intlItems, cnItems);
    assert.equal(aligned.uniqueEnToLocal.get("Grand Spectrum"), "聚光之石");
    assert.equal(aligned.uniqueEnToLocal.get("From Nothing"), "无根之源");
    assert.equal(aligned.baseEnToLocal.get("Diamond"), "宝钻");
    // Reordered Grand Spectrum rows must NEVER bind Ruby -> 蓝玉 or Emerald -> 红玉
    assert.equal(aligned.baseEnToLocal.has("Ruby"), false);
    assert.equal(aligned.baseEnToLocal.has("Emerald"), false);
    assert.equal(aligned.baseEnToLocal.has("Sapphire"), false);
  });
});
