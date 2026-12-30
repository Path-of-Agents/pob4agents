// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { loadTrade2MetaBundle, resolveTrade2MetaFixtureDir } from "../src/trade/meta_store.js";
import {
  buildQueryFromSpecialJewelDescriptor,
  buildTimelessJewelQuery,
  isKnownTrade2StatId,
  isValidOfficialTrade2StatId,
  OFFICIAL_TRADE2_STAT_ID_RE,
  TIMELESS_CONQUEROR_OPTIONS,
  TIMELESS_CONQUEROR_PREFIX,
  type TimelessConqueror,
} from "../src/trade/special_jewels.js";

const EXPECTED_TIMELESS_CONQUERORS: ReadonlyArray<readonly [TimelessConqueror, number, string]> = [
  ["Vorana", 21, "Heroic Tragedy"],
  ["Medved", 22, "Heroic Tragedy"],
  ["Olroth", 23, "Heroic Tragedy"],
  ["Amanamu", 24, "Undying Hate"],
  ["Kulemak", 25, "Undying Hate"],
  ["Kurgal", 26, "Undying Hate"],
  ["Tecrod", 27, "Undying Hate"],
  ["Ulaman", 28, "Undying Hate"],
];

describe("@pob4agents/market Trade2 special jewels & 1.0 stat ID validation", () => {
  it("supports all 8 PoE2 1.0 Timeless Jewel conquerors (Kalguur + Abyssals) with securable lock and R-01 disclosure", async () => {
    assert.deepEqual(
      Object.entries(TIMELESS_CONQUEROR_OPTIONS),
      EXPECTED_TIMELESS_CONQUERORS.map(([name, optionId]) => [name, optionId]),
    );

    const fixtureDir = resolveTrade2MetaFixtureDir();
    assert.ok(fixtureDir !== null, "Expected bundled trade2_meta fixture dir");
    const intlBundle = await loadTrade2MetaBundle("intl", { fixtureDir });
    const twBundle = await loadTrade2MetaBundle("tw", { fixtureDir });
    assert.equal(intlBundle.league, "Conquerors of Wraeclast");
    assert.equal(twBundle.league, "瓦爾克拉斯征服者");

    const intlKnown = new Set(intlBundle.statTextById.keys());
    const twKnown = new Set(twBundle.statTextById.keys());

    for (const [conqueror, optionId, uniqueName] of EXPECTED_TIMELESS_CONQUERORS) {
      const expectedStatId = `${TIMELESS_CONQUEROR_PREFIX}${optionId}`;
      assert.equal(isKnownTrade2StatId(expectedStatId, intlKnown), true, `intl ${conqueror}`);
      assert.equal(isKnownTrade2StatId(expectedStatId, twKnown), true, `tw ${conqueror}`);

      const built = buildTimelessJewelQuery(conqueror, {
        realm: "intl",
        league: intlBundle.league,
        localizedUniqueName: uniqueName,
        seed: 2048,
        knownStatIds: intlKnown,
      });
      assert.equal(built.jewelKind, "timeless");
      assert.equal(built.fellBackToUniqueNameOnly, undefined);
      assert.equal(built.queryPayload.query.status.option, "securable");
      assert.equal(built.queryPayload.query.name, uniqueName);
      assert.equal(built.queryPayload.query.stats?.[0]?.filters[0]?.id, expectedStatId);
      assert.deepEqual(built.queryPayload.query.stats?.[0]?.filters[0]?.value, {
        min: 2048,
        max: 2048,
      });
      assert.ok((built.r01Disclosure ?? "").includes("R-01"));
      assert.ok((built.r01Disclosure ?? "").includes("Zero-LUT TinyMT32"));
      assert.ok((built.r01Disclosure ?? "").includes("red_text_probe"));
    }
  });

  it("rejects prototype-chain keys and unknown conquerors in buildTimelessJewelQuery with echoArg sanitization", () => {
    for (const bad of [
      "constructor",
      "toString",
      "__proto__",
      "Unknown\nInjected",
      "x".repeat(80),
    ]) {
      assert.throws(
        () =>
          Reflect.apply(buildTimelessJewelQuery, undefined, [
            bad,
            { realm: "intl", league: "Conquerors of Wraeclast" },
          ]),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          !err.message.includes("\n") &&
          !err.message.includes("\r") &&
          !err.message.includes("Injected") &&
          !err.message.includes("x".repeat(80)),
      );
    }
  });

  it("preserves R-01 disclosure for localized Timeless descriptors while keeping Against the Darkness as unique_jewel", () => {
    for (const uniqueName of ["Undying Hate", "永生之恨", "不朽恨意", "英雄的悲歌", "英雄悲劇"]) {
      const res = buildQueryFromSpecialJewelDescriptor(
        {
          uniqueName,
          baseType: "Timeless Jewel",
          statFilters: [{ id: "explicit.stat_3418580811|24", value: { min: 1500, max: 1500 } }],
        },
        { realm: "intl", league: "Conquerors of Wraeclast" },
      );
      assert.equal(res.jewelKind, "timeless", uniqueName);
      assert.equal(res.queryPayload.query.status.option, "securable");
      assert.ok((res.r01Disclosure ?? "").includes("R-01"));
    }

    const atd = buildQueryFromSpecialJewelDescriptor(
      {
        jewelFamily: "Against the Darkness",
        uniqueName: "Against the Darkness",
        baseType: "Time-Lost Diamond",
        statFilters: [{ id: "explicit.stat_1060572482" }],
      },
      { realm: "intl", league: "Conquerors of Wraeclast" },
    );
    assert.equal(atd.jewelKind, "unique_jewel");
    assert.equal(atd.r01Disclosure, undefined);
  });

  it("accepts all official PoE2 1.0 Trade2 stat_id domains and formats while rejecting synthetic or malformed IDs", async () => {
    const validIds = [
      "explicit.stat_3299347043",
      "explicit.stat_3418580811|24",
      "implicit.stat_4041853756",
      "enchant.stat_2954116742|1546",
      "rune.stat_12345",
      "fractured.stat_54321",
      "desecrated.stat_98765|2",
      "sanctified.stat_77777",
      "crafted.stat_1050105434",
      "sanctum.stat_4021952979",
      "sanctum.sanctum_effect_62326",
      "explicit.forgemarked|17",
      "skill.stat_123456",
      "skill.stat_123456|2",
      "skill.shield_block",
      "skill.unique_dusk_vigil_triggered_blazing_cluster",
      "pseudo.pseudo_number_of_uses_remaining",
    ];
    for (const id of validIds) {
      assert.equal(OFFICIAL_TRADE2_STAT_ID_RE.test(id), true, `expected valid: ${id}`);
      assert.equal(isValidOfficialTrade2StatId(id), true, `expected valid helper: ${id}`);
    }

    const invalidIds = [
      "",
      "   ",
      "drifted_1_0",
      "explicit.stat_fake",
      "explicit.stat_123|abc",
      "explicit.stat_123|1|2",
      "explicit.forgemarked",
      "explicit.forgemarked|",
      "explicit.forgemarked|abc",
      "implicit.forgemarked|1",
      "sanctum.sanctum_effect_",
      "sanctum.sanctum_effect_abc",
      "explicit.sanctum_effect_123",
      "skill.",
      "skill.a",
      "skill.stat_",
      "skill.stat_fake",
      "skill.synthetic_1",
      "skill.placeholder_1",
      "skill.fake_mod",
      "skill.dummy_skill",
      `skill.${"a".repeat(200)}`,
      "skill.123bad",
      "skill.ShieldBlock",
      "skill.shield_block|1",
      "corrupted.stat_12345",
      "pseudo.total_life",
      "explicit.stat_123\nexplicit.stat_456",
      "explicit.stat_123;DROP TABLE",
      `explicit.stat_${"9".repeat(5000)}!`,
    ];
    for (const id of invalidIds) {
      assert.equal(OFFICIAL_TRADE2_STAT_ID_RE.test(id), false, `expected invalid: ${id}`);
      assert.equal(isValidOfficialTrade2StatId(id), false, `expected invalid helper: ${id}`);
    }

    // Every stat ID in the bundled 1.0 intl & tw trade2_meta snapshots must pass OFFICIAL_TRADE2_STAT_ID_RE.
    const fixtureDir = resolveTrade2MetaFixtureDir();
    assert.ok(fixtureDir !== null);
    for (const realm of ["intl", "tw"] as const) {
      const bundle = await loadTrade2MetaBundle(realm, { fixtureDir });
      for (const statId of bundle.statTextById.keys()) {
        assert.equal(
          OFFICIAL_TRADE2_STAT_ID_RE.test(statId),
          true,
          `Bundled ${realm} stat_id failed OFFICIAL_TRADE2_STAT_ID_RE: ${statId}`,
        );
      }
    }
  });
});
