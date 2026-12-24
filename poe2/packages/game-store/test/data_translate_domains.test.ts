// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildUniqueTitleLookupList,
  indexUniqueZhCandidates,
  resolveCanonicalUniqueTitle,
  selectCanonicalUniqueCn,
} from "@pob4agents/core";
import { slugifyTranslateId } from "../src/data_query_translate_catalog.js";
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
    assert.ok(
      innervateItem !== undefined,
      "expected Innervate cross-realm hit for 亢奋 in CN mode",
    );
    assert.equal(innervateItem.cn, "闪电支配");
    assert.equal(innervateItem.matchedVia, "tw_cross_realm");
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

  it("restores legacy search aliases & affinity grant/statId lookups without leaking them into officialAliases", () => {
    const legacyProbes: ReadonlyArray<
      readonly [string, (typeof ALL_TRANSLATE_DOMAINS)[number], string, string]
    > = [
      ["魔血", "unique", "Mageblood", "法师之血"],
      ["水井之心", "unique", "Heart of the Well", "泉井之心"],
      ["女术士", "passive", "Sorceress", "术士"],
      ["时空术士", "passive", "Chronomancer", "塑时术师"],
      ["奇塔弗铁匠", "passive", "Smith of Kitava", "奇塔弗匠师"],
      ["暗影刺客", "passive", "Shadow", "暗影"],
      ["The Duelist", "passive", "Duelist", "决斗者"],
      ["explicit.stat_1867001943|1", "affinity", "Lesser Molten Affinity", "低阶熔火亲和"],
      ["赋有低阶熔火亲和", "affinity", "Lesser Molten Affinity", "低阶熔火亲和"],
      ["获得 低阶熔火亲和", "affinity", "Lesser Molten Affinity", "低阶熔火亲和"],
    ];

    for (const [term, expectedDomain, expectedEn, expectedCn] of legacyProbes) {
      const res = queryGameData("translate", term, { store, realm: "cn", limit: 20 });
      const hit = res.items.find((i) => i.domain === expectedDomain && i.en === expectedEn);
      assert.ok(
        hit !== undefined,
        `expected '${term}' -> ${expectedDomain}:${expectedEn}, got ${JSON.stringify(res.items.slice(0, 5))}`,
      );
      assert.equal(hit.cn, expectedCn);
      assert.ok(
        hit.matchedVia === "search_alias" || hit.matchedVia === "search_field",
        `expected search_alias/search_field matchedVia for '${term}', got ${String(hit.matchedVia)}`,
      );
    }

    // Exported officialAliases must NEVER contain community/search-only aliases
    const exported = exportTranslateCatalog(store);
    const forbiddenExportChecks: ReadonlyArray<readonly [string, readonly string[]]> = [
      ["Mageblood", ["魔血", "Mage's Legacy", "Mageblood Utility Belt"]],
      ["Heart of the Well", ["水井之心", "Heart of the Well Diamond"]],
      ["Sorceress", ["女术士", "魔巫"]],
      ["Chronomancer", ["时空术士", "时光术士"]],
      ["Smith of Kitava", ["奇塔弗铁匠"]],
      ["Shadow", ["暗影刺客", "The Shadow"]],
      ["Duelist", ["The Duelist", "决斗"]],
      ["Lesser Molten Affinity", ["explicit.stat_1867001943|1", "获得 低阶熔火亲和"]],
    ];
    for (const [canonicalEn, communityTerms] of forbiddenExportChecks) {
      const entry = exported.entries[canonicalEn];
      assert.ok(entry !== undefined, `expected exported entry for ${canonicalEn}`);
      for (const bad of communityTerms) {
        assert.equal(
          entry.officialAliases.includes(bad),
          false,
          `community/search alias '${bad}' must NOT leak into officialAliases of ${canonicalEn}`,
        );
      }
    }
  });

  it("canonicalizes Against the Darkness to 抗衡黑暗 with zero duplicate uniques regardless of zh_to_unique insertion order", () => {
    for (const q of [
      "Against the Darkness",
      "Against the Darkness Time-Lost Diamond",
      "抗衡黑暗",
      "力抗黑暗",
    ]) {
      const res = queryGameData("translate", q, {
        store,
        realm: "cn",
        translateDomains: ["unique"],
      });
      const atdHits = res.items.filter((i) =>
        String(i.en).toLowerCase().startsWith("against the darkness"),
      );
      assert.equal(
        atdHits.length,
        1,
        `expected exactly 1 deduplicated Against the Darkness unique for '${q}', got ${JSON.stringify(atdHits)}`,
      );
      assert.equal(atdHits[0]?.en, "Against the Darkness");
      assert.equal(atdHits[0]?.cn, "抗衡黑暗");
    }

    const exported = exportTranslateCatalog(store, { domains: ["unique"] });
    assert.equal(exported.entries["Against the Darkness"]?.cn, "抗衡黑暗");
    assert.equal(exported.entries["Against the Darkness Time-Lost Diamond"], undefined);

    // Order-independence proof: swapping zh_to_unique key order yields identical canonical CN
    const orderA = { 力抗黑暗: "Against the Darkness", 抗衡黑暗: "Against the Darkness" };
    const orderB = { 抗衡黑暗: "Against the Darkness", 力抗黑暗: "Against the Darkness" };
    const titlesA = buildUniqueTitleLookupList(orderA);
    const titlesB = buildUniqueTitleLookupList(orderB);
    assert.equal(
      resolveCanonicalUniqueTitle("Against the Darkness Time-Lost Diamond", titlesA),
      "Against the Darkness",
    );
    assert.equal(
      resolveCanonicalUniqueTitle("Against the Darkness Time-Lost Diamond", titlesB),
      "Against the Darkness",
    );
    const selA = selectCanonicalUniqueCn(
      "抗衡黑暗",
      indexUniqueZhCandidates(orderA).get("against the darkness"),
    );
    const selB = selectCanonicalUniqueCn(
      "抗衡黑暗",
      indexUniqueZhCandidates(orderB).get("against the darkness"),
    );
    assert.deepEqual(selA, { cn: "抗衡黑暗", secondaryCn: ["力抗黑暗"] });
    assert.deepEqual(selB, selA);
    // Even without refNameZh, bucket selection is identical regardless of insertion order
    assert.deepEqual(
      indexUniqueZhCandidates(orderA).get("against the darkness"),
      indexUniqueZhCandidates(orderB).get("against the darkness"),
    );
  });

  it("reports consistent cnStatus across cn/tw/intl realms for single and batch queries", () => {
    for (const realm of ["cn", "tw", "intl"] as const) {
      // Has CN
      const hasCn = queryGameData("translate", "Spark", {
        store,
        realm,
        translateDomains: ["gem"],
      });
      assert.equal(hasCn.cnStatus, "OK", `Spark must be cnStatus=OK in realm=${realm}`);

      // Missing CN (Explosives Expert has no official CN yet)
      const noCn = queryGameData("translate", "Explosives Expert", {
        store,
        realm,
        translateDomains: ["passive"],
      });
      assert.ok(noCn.items.length >= 1);
      assert.equal(noCn.items[0]?.cnStatus, "NO_CN");
      assert.equal(
        noCn.cnStatus,
        "NO_CN",
        `top-level cnStatus must be NO_CN for Explosives Expert in realm=${realm}`,
      );

      // Zero hits
      const zero = queryGameData("translate", "ZzzNoSuchTerm99999", { store, realm });
      assert.equal(zero.count, 0);
      assert.equal(zero.cnStatus, "NO_CN", `zero-hit cnStatus must be NO_CN in realm=${realm}`);

      // Mixed batch (1 with CN + 1 missing CN + 1 zero-hit)
      const batch = queryTranslateBatch(
        store,
        ["Spark", "Explosives Expert", "ZzzNoSuchTerm99999"],
        realm,
        10,
      );
      assert.equal(batch.results[0]?.cnStatus, "OK");
      assert.equal(batch.results[1]?.cnStatus, "NO_CN");
      assert.equal(batch.results[2]?.cnStatus, "NO_CN");
    }
  });

  it("handles linear slugifyTranslateId, prototype keys, and empty queries safely", () => {
    assert.equal(slugifyTranslateId("omen", "Omen of Whittling"), "omen:omen_of_whittling");
    assert.equal(slugifyTranslateId("gem", "___Spark---Nova___"), "gem:spark_nova");
    assert.equal(slugifyTranslateId("gem", "电球"), "gem:电球");
    assert.equal(slugifyTranslateId("stat", "   ___   "), "stat:___");
    const longUnderscores = "_".repeat(50_000);
    assert.equal(slugifyTranslateId("stat", longUnderscores), `stat:${longUnderscores}`);
    assert.equal(slugifyTranslateId("stat", `${longUnderscores}abc${longUnderscores}`), "stat:abc");

    for (const protoKey of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      const single = queryGameData("translate", protoKey, { store, realm: "cn" });
      assert.equal(single.count, 0);
      assert.equal(single.cnStatus, "NO_CN");
    }
    const exported = exportTranslateCatalog(store);
    assert.equal(Object.getPrototypeOf(exported.entries), null);
    for (const protoKey of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      assert.equal(Object.hasOwn(exported.entries, protoKey), false);
    }

    const emptyBatch = queryTranslateBatch(store, ["", "   "], "cn", 10);
    assert.deepEqual(emptyBatch.queries, []);
    assert.equal(emptyBatch.totalCount, 0);
    assert.deepEqual(emptyBatch.results, []);
  });

  it("resolves Entwined Realities bidirectionally and applies consistent default intl vs cn realm semantics across gem and passive domains", () => {
    const enToCn = queryGameData("translate", "Entwined Realities", { store, realm: "cn" });
    assert.equal(enToCn.count, 1);
    assert.equal(enToCn.items[0]?.id, "asc_entwined_realities");
    assert.equal(enToCn.items[0]?.cn, "纠缠实相");
    assert.equal(enToCn.items[0]?.targetRealmValue, "纠缠实相");

    const cnToEn = queryGameData("translate", "纠缠实相", { store, realm: "cn" });
    assert.equal(cnToEn.count, 1);
    assert.equal(cnToEn.items[0]?.en, "Entwined Realities");
    assert.equal(cnToEn.items[0]?.targetRealmValue, "纠缠实相");

    for (const [term, domain, expectedCn] of [
      ["Spark", "gem", "电球"],
      ["Pure Power", "passive", "纯粹力量"],
      ["Entwined Realities", "passive", "纠缠实相"],
    ] as const) {
      const intlRes = queryGameData("translate", term, {
        store,
        translateDomains: [domain],
      });
      const cnRes = queryGameData("translate", term, {
        store,
        realm: "cn",
        translateDomains: [domain],
      });
      assert.equal(intlRes.realm, "intl");
      assert.equal(cnRes.realm, "cn");
      const intlHit = intlRes.items.find((i) => i.en === term);
      const cnHit = cnRes.items.find((i) => i.en === term);
      assert.ok(intlHit !== undefined, `missing intl hit for ${domain}:${term}`);
      assert.ok(cnHit !== undefined, `missing cn hit for ${domain}:${term}`);
      assert.equal(intlHit.targetRealmValue, term);
      assert.equal(intlHit.cn, expectedCn);
      assert.equal(cnHit.targetRealmValue, expectedCn);
    }
  });
});
