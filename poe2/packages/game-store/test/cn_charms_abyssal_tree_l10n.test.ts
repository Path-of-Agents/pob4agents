// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasStrictTraditionalHan } from "@pob4agents/core";
import { POE2_NON_ANOINTABLE_NOTABLES_I18N } from "@pob4agents/game-data";
import { expandZhTreeQueryTerms } from "../src/data_query_tree_zh.js";
import { exportTranslateCatalog, GameDataStore, queryGameData } from "../src/index.js";

const ALL_13_CHARM_BASES_CN: ReadonlyArray<readonly [string, string]> = [
  ["Amethyst Charm", "紫晶咒符"],
  ["Antidote Charm", "抗毒咒符"],
  ["Cleansing Charm", "净化咒符"],
  ["Dousing Charm", "浸润咒符"],
  ["Golden Charm", "黄金咒符"],
  ["Grounding Charm", "根基咒符"],
  ["Ruby Charm", "红玉咒符"],
  ["Sapphire Charm", "蓝玉咒符"],
  ["Silver Charm", "真银咒符"],
  ["Staunching Charm", "止血咒符"],
  ["Stone Charm", "磐石咒符"],
  ["Thawing Charm", "融冰咒符"],
  ["Topaz Charm", "黄玉咒符"],
];

describe("PoE2 1.0 CN charm bases, abyssal/desecrated Spirit translations, and tree #32905 zhCn", () => {
  // Explicitly omit engineDir/l10nDir to prove 100% offline bundled SSOT coverage.
  const store = new GameDataStore();

  it("resolves all 13 PoE2 1.0 Charm bases bidirectionally via data base and data translate", () => {
    for (const [en, cn] of ALL_13_CHARM_BASES_CN) {
      const baseByCn = queryGameData("base", cn, { store, realm: "cn" });
      assert.ok(
        baseByCn.count >= 1,
        `expected data base '${cn}' --realm cn to hit, got count=${baseByCn.count}`,
      );
      const cnHit = baseByCn.items.find((item) => item.name === en);
      assert.ok(
        cnHit !== undefined,
        `expected '${cn}' to resolve to '${en}', got ${JSON.stringify(baseByCn.items)}`,
      );
      assert.equal(cnHit.localizedName, cn);

      const baseByEn = queryGameData("base", en, { store, realm: "cn" });
      const enHit = baseByEn.items.find((item) => item.name === en);
      assert.ok(enHit !== undefined, `expected '${en}' base hit`);
      assert.equal(enHit.localizedName, cn);

      const trByCn = queryGameData("translate", cn, {
        store,
        realm: "cn",
        translateDomains: ["base"],
      });
      assert.equal(trByCn.cnStatus, "OK");
      assert.ok(
        trByCn.items.some((item) => item.en === en && item.cn === cn),
        `expected translate '${cn}' -> ${en}/${cn}, got ${JSON.stringify(trByCn.items)}`,
      );

      const trByEn = queryGameData("translate", en, {
        store,
        realm: "cn",
        translateDomains: ["base"],
      });
      assert.equal(trByEn.cnStatus, "OK");
      assert.ok(
        trByEn.items.some((item) => item.en === en && item.cn === cn),
        `expected translate '${en}' -> ${en}/${cn}, got ${JSON.stringify(trByEn.items)}`,
      );
    }

    // Legacy pre-1.0 CN alias `蓝宝石咒符` still resolves to Sapphire Charm with canonical CN `蓝玉咒符`
    const legacySapphire = queryGameData("translate", "蓝宝石咒符", {
      store,
      realm: "cn",
      translateDomains: ["base"],
    });
    assert.equal(legacySapphire.cnStatus, "OK");
    assert.ok(legacySapphire.items.some((i) => i.en === "Sapphire Charm" && i.cn === "蓝玉咒符"));
  });

  it("keeps 守魂者 (Spiritkeeper) strictly on the Abyssal notable and binds 阿曼娜姆之/阿姆那姆之/of Amanamu to desecrated mods", () => {
    const cnHit = queryGameData("translate", "守魂者", { store, realm: "cn" });
    assert.ok(cnHit.count >= 1, "expected 守魂者 to match Spiritkeeper");
    assert.equal(cnHit.cnStatus, "OK");
    const sk = cnHit.items.find((item) => item.en === "Spiritkeeper");
    assert.ok(sk !== undefined, `expected Spiritkeeper hit, got ${JSON.stringify(cnHit.items)}`);
    assert.equal(sk.domain, "passive");
    assert.equal(sk.cn, "守魂者");
    assert.equal(sk.targetRealmValue, "守魂者");
    assert.equal(sk.cnStatus, "OK");

    // Explicit negative assertions: 守魂者 / Spiritkeeper MUST NOT conflate with "of Amanamu" desecrated mods.
    assert.equal(
      cnHit.items.some(
        (item) =>
          item.en === "of Amanamu" ||
          String(item.id ?? "").includes("Amanamu") ||
          item.kind === "desecrated_mod",
      ),
      false,
      `守魂者 must not yield of Amanamu desecrated mods: ${JSON.stringify(cnHit.items)}`,
    );
    const modWrongQuery = queryGameData("mod", "守魂者", { store, realm: "cn" });
    assert.equal(
      modWrongQuery.items.some((item) => String(item.modId ?? "").includes("Amanamu")),
      false,
      `data mod '守魂者' must not match Amanamu desecrated mods: ${JSON.stringify(modWrongQuery.items)}`,
    );

    const enHit = queryGameData("translate", "Spiritkeeper", { store, realm: "cn" });
    assert.equal(enHit.cnStatus, "OK");
    assert.ok(enHit.items.some((item) => item.en === "Spiritkeeper" && item.cn === "守魂者"));
    assert.equal(
      enHit.items.some((item) => String(item.id ?? "").includes("Amanamu")),
      false,
      "Spiritkeeper must not yield Amanamu desecrated mods",
    );

    // Verified official CN/TW/EN bindings for "of Amanamu" desecrated mods (CN 阿曼娜姆之, TW 阿姆那姆之).
    for (const q of [
      "阿曼娜姆之",
      "阿姆那姆之",
      "of Amanamu",
      "AbyssModHelmAmanamuSuffixSpiritReservationEfficiency",
    ]) {
      const tr = queryGameData("translate", q, { store, realm: "cn" });
      assert.equal(tr.cnStatus, "OK", `expected cnStatus=OK for '${q}'`);
      const hit = tr.items.find(
        (item) => item.id === "AbyssModHelmAmanamuSuffixSpiritReservationEfficiency",
      );
      assert.ok(
        hit !== undefined,
        `expected AbyssModHelmAmanamuSuffixSpiritReservationEfficiency for '${q}', got ${JSON.stringify(tr.items)}`,
      );
      assert.equal(hit.en, "of Amanamu");
      assert.equal(hit.cn, "阿曼娜姆之");
      assert.equal(hit.tw, "阿姆那姆之");
      assert.equal(hit.targetRealmValue, "阿曼娜姆之");
      assert.equal(hasStrictTraditionalHan(String(hit.cn)), false);
    }

    const twTr = queryGameData("translate", "阿姆那姆之", { store, realm: "tw" });
    const twHit = twTr.items.find(
      (item) => item.id === "AbyssModHelmAmanamuSuffixSpiritReservationEfficiency",
    );
    assert.ok(twHit !== undefined, `expected TW hit for 阿姆那姆之`);
    assert.equal(twHit.targetRealmValue, "阿姆那姆之");

    for (const modQ of ["阿曼娜姆之", "阿姆那姆之", "of Amanamu"]) {
      const modQuery = queryGameData("mod", modQ, { store, realm: "cn" });
      assert.ok(
        modQuery.count >= 3,
        `expected >= 3 Amanamu desecrated mods for '${modQ}', got ${modQuery.count}`,
      );
      assert.ok(
        modQuery.items.some(
          (item) =>
            item.modId === "AbyssModHelmAmanamuSuffixSpiritReservationEfficiency" &&
            item.name === "of Amanamu" &&
            item.nameCn === "阿曼娜姆之" &&
            item.nameTw === "阿姆那姆之",
        ),
      );
    }

    const desecratedResEff = queryGameData("translate", "精魂保留效能提高 #%", {
      store,
      realm: "cn",
      translateDomains: ["stat"],
    });
    assert.equal(desecratedResEff.cnStatus, "OK");
    assert.ok(
      desecratedResEff.items.some(
        (item) => item.en === "#% increased Spirit Reservation Efficiency",
      ),
    );
  });

  it("surfaces zhCn for tree node #32905 (Entwined Realities) and other bundled 1.0 ascendancy nodes offline", () => {
    const res = queryGameData("tree", "", {
      store,
      realm: "cn",
      treeNodeIds: [32905],
      preferBundledTree: true,
    });
    assert.equal(res.count, 1);
    assert.equal(res.items[0]?.nodeId, 32905);
    assert.equal(res.items[0]?.name, "Entwined Realities");
    assert.equal(res.items[0]?.zhCn, "纠缠实相");
  });

  it("resolves all shadowed CN main bases, cross-stem charm compounds, ModVeiled spirit templates, and non-anointable notables with zero TW leakage", () => {
    // 1. Shadowed main bases: both EN bases sharing the same CN label must appear in `data base --realm cn`
    const shadowedPairs: ReadonlyArray<readonly [string, readonly string[]]> = [
      ["华饰手套", ["Adorned Gloves", "Embellished Gloves"]],
      ["隐士束衣", ["Anchorite Garb", "Hermit Garb"]],
      ["鹿角法器", ["Antler Focus", "Staghorn Focus"]],
      ["狂怒魔符", ["Frenzied Talisman", "Fury Talisman"]],
      ["霹雳节杖", ["Bolting Quarterstaff", "Crackling Quarterstaff"]],
      ["远古护手", ["Ancient Gauntlets", "Ancient Mitts"]],
      ["强盗之锤", ["Bandit Mace", "Brigand Mace"]],
      ["战镐", ["Battle Pick", "Warpick"]],
      ["怒嚎魔符", ["Howling Talisman", "Roaring Talisman"]],
      ["坚固战弩", ["Robust Crossbow", "Sturdy Crossbow"]],
    ];
    for (const [cn, expectedEnList] of shadowedPairs) {
      const baseRes = queryGameData("base", cn, { store, realm: "cn", limit: 10 });
      const names = new Set(baseRes.items.map((item) => String(item.name ?? "")));
      for (const expectedEn of expectedEnList) {
        assert.ok(
          names.has(expectedEn),
          `expected data base '${cn}' --realm cn to include '${expectedEn}', got ${JSON.stringify([...names])}`,
        );
      }
      const trRes = queryGameData("translate", cn, {
        store,
        realm: "cn",
        translateDomains: ["base"],
      });
      assert.equal(trRes.cnStatus, "OK");
      const trEns = new Set(trRes.items.map((item) => String(item.en ?? "")));
      for (const expectedEn of expectedEnList) {
        assert.ok(
          trEns.has(expectedEn),
          `expected data translate '${cn}' to include '${expectedEn}', got ${JSON.stringify([...trEns])}`,
        );
      }
    }

    // 2. Cross-stem charm compounds resolve cleanly in both `data base --realm cn` and `data translate`
    const crossStemCharms: ReadonlyArray<readonly [string, string]> = [
      ["蓝玉咒符", "Sapphire Charm"],
      ["白银咒符", "Silver Charm"],
      ["岩石咒符", "Stone Charm"],
      ["灭火咒符", "Dousing Charm"],
      ["解冻咒符", "Thawing Charm"],
      ["解毒咒符", "Antidote Charm"],
      ["接地咒符", "Grounding Charm"],
    ];
    for (const [cn, expectedEn] of crossStemCharms) {
      const baseRes = queryGameData("base", cn, { store, realm: "cn" });
      assert.ok(
        baseRes.items.some((item) => item.name === expectedEn),
        `expected cross-stem charm '${cn}' -> '${expectedEn}' in data base`,
      );
      const trRes = queryGameData("translate", cn, {
        store,
        realm: "cn",
        translateDomains: ["base"],
      });
      assert.equal(trRes.cnStatus, "OK");
      assert.ok(
        trRes.items.some((item) => item.en === expectedEn),
        `expected cross-stem charm '${cn}' -> '${expectedEn}' in data translate`,
      );
    }

    // 3. ModVeiled Spirit Reservation Efficiency templates present in both patch and craft_l10n
    const patch = store.getWegameCnStatPatch();
    assert.equal(
      patch.templates["精魂保留效能提高 #%"],
      "#% increased Spirit Reservation Efficiency",
    );
    assert.equal(
      patch.templates["技能的精魂保留效能提高 #%"],
      "#% increased Spirit Reservation Efficiency of Skills",
    );
    assert.equal(
      patch.templates["每 100 点生命上限使增益技能的精魂保留效能提高 #%"],
      "#% increased Spirit Reservation Efficiency of Buff Skills per 100 Maximum Life",
    );
    assert.equal(patch.zhToUnique.黑暗王座, "Darkness Enthroned");
    const l10n = store.getCraftL10n();
    assert.equal(
      l10n.zhStatTemplates["精魂保留效能提高 {0}%"],
      "{0}% increased Spirit Reservation Efficiency",
    );

    // 4. Verified simplified CN non-anointable notables (e.g. Oracle `Hidden Forms` / `隐迹藏形`)
    assert.ok(POE2_NON_ANOINTABLE_NOTABLES_I18N.length >= 100);
    for (const entry of POE2_NON_ANOINTABLE_NOTABLES_I18N) {
      assert.equal(
        hasStrictTraditionalHan(entry.cn),
        false,
        `Traditional Han leaked in non-anointable notable '${entry.en}': '${entry.cn}'`,
      );
    }
    const hiddenTree = queryGameData("tree", "", {
      store,
      realm: "cn",
      treeNodeIds: [479],
      preferBundledTree: true,
    });
    assert.equal(hiddenTree.count, 1);
    assert.equal(hiddenTree.items[0]?.name, "Hidden Forms");
    assert.equal(hiddenTree.items[0]?.zhCn, "隐迹藏形");

    const hiddenTr = queryGameData("translate", "隐迹藏形", {
      store,
      realm: "cn",
      translateDomains: ["passive"],
    });
    assert.equal(hiddenTr.cnStatus, "OK");
    assert.ok(hiddenTr.items.some((item) => item.en === "Hidden Forms" && item.cn === "隐迹藏形"));
  });

  it("expands both official CN Armour Break forms in tree search while preserving official CN keyword vs stat labels", () => {
    assert.deepEqual(expandZhTreeQueryTerms("护甲破损"), ["armour break"]);
    assert.deepEqual(expandZhTreeQueryTerms("护甲粉碎"), ["armour break"]);

    const exported = exportTranslateCatalog(store, { includeStats: true });
    assert.equal(exported.entries["Armour Break"]?.domain, "keyword");
    assert.equal(exported.entries["Armour Break"]?.cn, "护甲粉碎");
    assert.equal(exported.entries["#% reduced Armour Break taken"]?.domain, "stat");
    assert.equal(exported.entries["#% reduced Armour Break taken"]?.cn, "受到的护甲破损降低 #%");
  });
});
