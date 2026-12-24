// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALL_TRANSLATE_DOMAINS,
  exportTranslateCatalog,
  GameDataStore,
  parseTranslateDomains,
  queryGameData,
  queryTranslateBatch,
  TRANSLATE_ENTITY_DOMAINS,
} from "../src/index.js";

describe("pob2 data translate across 9 entity domains + stat, disambiguation, NO_CN, obtainability, and export", () => {
  const store = new GameDataStore();

  it("covers all 9 entity domains plus optional stat and validates --domain strictly", () => {
    assert.deepEqual(TRANSLATE_ENTITY_DOMAINS, [
      "gem",
      "unique",
      "base",
      "passive",
      "currency",
      "omen",
      "rune",
      "keyword",
      "affinity",
    ]);
    assert.deepEqual(ALL_TRANSLATE_DOMAINS, [...TRANSLATE_ENTITY_DOMAINS, "stat"]);

    const probes: ReadonlyArray<readonly [string, (typeof ALL_TRANSLATE_DOMAINS)[number], string]> =
      [
        ["Spark", "gem", "电球"],
        ["Pale Sovereign's Demand", "unique", "苍白王谕"],
        ["Kamasan Tiara", "base", "卡马萨冠冕"],
        ["Chaos Inoculation", "passive", "异灵之体"],
        ["Exalted Orb", "currency", "崇高石"],
        ["Omen of Whittling", "omen", "消减预兆"],
        ["Storm Rune", "rune", "风暴符文"],
        ["Spirit-Influenced", "keyword", "鬼灵影响"],
        ["Greater Fulmination Affinity", "affinity", "高阶雷鸣亲和"],
        ["#% increased Physical Damage", "stat", "物理伤害提高 #%"],
      ];

    for (const [term, domain, expectedCn] of probes) {
      const res = queryGameData("translate", term, {
        store,
        realm: "cn",
        translateDomains: [domain],
      });
      assert.ok(res.count >= 1, `expected >=1 match for ${domain}:${term}`);
      assert.ok(
        res.items.every((item) => item.domain === domain),
        `expected all items in domain '${domain}'`,
      );
      assert.ok(
        res.items.some((item) => item.cn === expectedCn && item.targetRealmValue === expectedCn),
        `expected CN='${expectedCn}' for ${domain}:${term}, got ${JSON.stringify(res.items.slice(0, 3))}`,
      );
    }

    assert.throws(() => parseTranslateDomains("not_a_domain"), /Unknown translate domain/i);
    assert.throws(() => parseTranslateDomains(" , "), /non-empty domain/i);
  });

  it("returns all homonym matches with domain/id/disambiguation and prevents CN/TW cross-realm hijack", () => {
    // `瘫痪` matches both Maim gem and Maim keyword (exact homonym)
    const maim = queryGameData("translate", "瘫痪", { store, realm: "cn", limit: 5 });
    const maimDomains = new Set(maim.items.filter((i) => i.en === "Maim").map((i) => i.domain));
    assert.ok(maimDomains.has("gem"), "expected Maim gem hit");
    assert.ok(maimDomains.has("keyword"), "expected Maim keyword hit");
    for (const item of maim.items) {
      assert.equal(typeof item.id, "string");
      assert.equal(typeof item.disambiguation, "string");
    }

    // `闪电` hits Lightning Bolt gem exact first + related entities without silently dropping domains
    const lightning = queryGameData("translate", "闪电", { store, realm: "cn", limit: 20 });
    assert.ok(lightning.items.some((i) => i.domain === "gem" && i.en === "Lightning Bolt"));

    // `近战` hits Melee keyword exact + Close Combat gems
    const melee = queryGameData("translate", "近战", { store, realm: "cn", limit: 20 });
    assert.ok(melee.items.some((i) => i.domain === "keyword" && i.en === "Melee"));
    assert.ok(melee.items.some((i) => i.domain === "gem" && String(i.en).includes("Close Combat")));

    // `亢奋` in CN mode must NEVER pretend Innervate's CN name is 亢奋 (Innervate CN is 闪电支配, TW is 亢奮)
    const innervateProbe = queryGameData("translate", "亢奋", { store, realm: "cn", limit: 20 });
    const innervateItem = innervateProbe.items.find((i) => i.en === "Innervate");
    if (innervateItem !== undefined) {
      assert.equal(innervateItem.cn, "闪电支配");
      assert.equal(innervateItem.matchedVia, "tw_cross_realm");
    }
    assert.ok(
      innervateProbe.items.some((i) => i.en === "Delirious Players" || i.en === "Mass Hysteria"),
      "expected real CN hits containing 亢奋",
    );
  });

  it("emits explicit NO_CN sentinel on missing CN without silent TW folding", () => {
    // Brand-new 1.0.1 notable without published CN translation
    const missingNotable = queryGameData("translate", "Explosives Expert", {
      store,
      realm: "cn",
      translateDomains: ["passive"],
    });
    const expItem = missingNotable.items.find((i) => i.en === "Explosives Expert");
    assert.ok(expItem !== undefined, "expected Explosives Expert entry");
    assert.equal(expItem.cnStatus, "NO_CN");
    assert.equal(expItem.targetRealmValue, "NO_CN");
    assert.equal(expItem.cn, undefined);

    // Unknown term completely absent from catalog
    const unknown = queryGameData("translate", "ZzzNonexistentTerm12345", {
      store,
      realm: "cn",
    });
    assert.equal(unknown.count, 0);
    assert.equal(unknown.cnStatus, "NO_CN");
    assert.equal(unknown.missingTranslations.length, 1);
  });

  it("filters unobtainable 1.0 gems by default and exposes obtainable=false with includeUnobtainable", () => {
    const filtered = queryGameData("translate", "Brutus' Brain", {
      store,
      realm: "cn",
      translateDomains: ["gem"],
    });
    assert.equal(
      filtered.items.some((i) => i.en === "Brutus' Brain"),
      false,
    );
    assert.ok((filtered.filteredUnobtainableCount ?? 0) >= 1);

    const included = queryGameData("translate", "Brutus' Brain", {
      store,
      realm: "cn",
      translateDomains: ["gem"],
      includeUnobtainable: true,
    });
    const hit = included.items.find((i) => i.en === "Brutus' Brain");
    assert.ok(hit !== undefined, "expected Brutus' Brain when includeUnobtainable=true");
    assert.equal(hit.obtainable, false);
    assert.equal(typeof hit.obtainabilityLabel, "string");
  });

  it("supports batch multi-term lookup and deterministic schemaVersion=1 export with officialAliases only", () => {
    const batch = queryTranslateBatch(
      store,
      ["Omen of Whittling", "Pale Sovereign's Demand"],
      "cn",
      10,
    );
    assert.equal(batch.mode, "batch");
    assert.equal(batch.results.length, 2);
    assert.ok(batch.results[0]?.items.some((i) => i.cn === "消减预兆"));
    assert.ok(batch.results[1]?.items.some((i) => i.cn === "苍白王谕"));

    // Default export covers 9 entity domains only (no stat)
    const expDefault = exportTranslateCatalog(store);
    assert.equal(expDefault.schemaVersion, 1);
    assert.equal(expDefault.includeStats, false);
    assert.deepEqual(expDefault.domains, [...TRANSLATE_ENTITY_DOMAINS]);
    assert.equal(Object.getPrototypeOf(expDefault.entries), null);
    assert.ok(
      expDefault.count >= 4_000,
      `expected >=4000 exported entities, got ${expDefault.count}`,
    );

    // Official cross-client alias for Pale Sovereign's Demand, zero community slang
    const pale = expDefault.entries["Pale Sovereign's Demand"];
    assert.ok(pale !== undefined);
    assert.equal(pale.cn, "苍白王谕");
    assert.equal(pale.tw, "蒼白君主的號令");
    assert.equal(pale.domain, "unique");
    assert.equal(pale.obtainable, true);
    assert.ok(pale.officialAliases.includes("苍白君主的号令"));

    // Multi-domain homonym preserves primary + otherDomains
    const maimExport = expDefault.entries.Maim;
    assert.ok(maimExport !== undefined);
    assert.equal(maimExport.domain, "gem");
    assert.ok(maimExport.otherDomains?.some((d) => d.domain === "keyword"));

    // Opt-in --domain stat exports stat templates cleanly
    const expStatOnly = exportTranslateCatalog(store, { domains: ["stat"] });
    assert.equal(expStatOnly.includeStats, true);
    assert.deepEqual(expStatOnly.domains, ["stat"]);
    assert.ok(expStatOnly.count >= 500, `expected >=500 stat templates, got ${expStatOnly.count}`);
    for (const val of Object.values(expStatOnly.entries).slice(0, 20)) {
      assert.equal(val.domain, "stat");
      assert.equal(val.en.includes("\n"), false);
    }
  });
});
