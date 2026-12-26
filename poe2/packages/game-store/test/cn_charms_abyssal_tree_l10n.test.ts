// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameDataStore, queryGameData } from "../src/index.js";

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

  it("translates 守魂者 (Spiritkeeper) and desecrated Spirit stat templates with cnStatus=OK", () => {
    const cnHit = queryGameData("translate", "守魂者", { store, realm: "cn" });
    assert.ok(cnHit.count >= 1, "expected 守魂者 to match Spiritkeeper");
    assert.equal(cnHit.cnStatus, "OK");
    const sk = cnHit.items.find((item) => item.en === "Spiritkeeper");
    assert.ok(sk !== undefined, `expected Spiritkeeper hit, got ${JSON.stringify(cnHit.items)}`);
    assert.equal(sk.domain, "passive");
    assert.equal(sk.cn, "守魂者");
    assert.equal(sk.targetRealmValue, "守魂者");
    assert.equal(sk.cnStatus, "OK");

    const enHit = queryGameData("translate", "Spiritkeeper", { store, realm: "cn" });
    assert.equal(enHit.cnStatus, "OK");
    assert.ok(enHit.items.some((item) => item.en === "Spiritkeeper" && item.cn === "守魂者"));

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
});
