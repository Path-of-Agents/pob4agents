// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import {
  buildFactCardIndex,
  buildPoe2ReferenceIndex,
  classifyFactProvenance,
  parseFactCards,
  queryCookbookEntries,
  queryFactCards,
  queryReferenceEntries,
} from "@pob4agents/game-data";
import {
  CookbookRuntimeBundleSchema,
  FACT_CARD_PROVENANCE_RE,
  FactCardSchema,
} from "@pob4agents/schema";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DATA_DIR = path.resolve(HERE, "../../../../assets/data");

function loadSsotFactIndex() {
  const raw = fs.readFileSync(path.join(ASSETS_DATA_DIR, "mechanics_facts.json"), "utf8");
  return buildFactCardIndex(parseFactCards(raw));
}

function loadSsotCookbookBundle() {
  const gz = fs.readFileSync(path.join(ASSETS_DATA_DIR, "mechanics_cookbook.json.gz"));
  const parsed: unknown = JSON.parse(gunzipSync(gz).toString("utf8"));
  return CookbookRuntimeBundleSchema.parse(parsed);
}

describe("@pob4agents/game-data ground default patch alignment and noise rejection", () => {
  const index = loadSsotFactIndex();
  const cookbook = loadSsotCookbookBundle();

  it("derives default top-level patch 1.0.0 from 1.0.0 SSOT index while preserving legacy 0.5.5 fixtures and explicit overrides", () => {
    assert.equal(index.patch, "1.0.0");

    const ssotRes = queryFactCards(index, "armour");
    assert.equal(ssotRes.patch, "1.0.0");
    assert.ok(ssotRes.cards.some((c) => c.slug === "armour_formula_and_before_resistances"));

    const explicitRes = queryFactCards(index, "armour", { patch: "0.5.5" });
    assert.equal(explicitRes.patch, "0.5.5");

    const legacyCards = parseFactCards([
      {
        slug: "legacy_armour_fixture",
        title: "Legacy Armour Rule",
        category: "defence",
        tags: ["armour"],
        poe1_or_stale_trap: "PoE1 5x",
        poe2_live_rule: "Legacy 0.5.5 armour rule",
        formula_expr: "DR = A / (A + 10 * Hit)",
        source_ref: "PoB2 Data/Misc.lua",
        patch_verified: "0.5.5",
      },
    ]);
    const legacyIndex = buildFactCardIndex(legacyCards);
    assert.equal(legacyIndex.patch, "0.5.5");
    assert.equal(queryFactCards(legacyIndex, "armour").patch, "0.5.5");

    const emptyIndex = buildFactCardIndex([]);
    assert.equal(emptyIndex.patch, "1.0.0");
    assert.equal(queryFactCards(emptyIndex, "armour").patch, "1.0.0");
  });

  it("returns zero unrelated cards or cookbook entries for fictional, stopword-heavy, or single-token-noise queries", () => {
    const noiseQueries = [
      "Quantum Banana Exploder",
      "Nonexistent 1.0 Mechanic XYZ",
      "Quantum Power Banana",
      "Fake Energy Banana",
      "Random of the Unknown",
      "Arbitrary in the on to by as",
      "__proto__ constructor toString",
      "valueOf hasOwnProperty prototype",
      "Completely Unknown Mechanic Widget",
      "the",
      "and",
      "for",
      "from",
      "are",
      "with",
      "of the",
      "in the",
    ] as const;

    for (const q of noiseQueries) {
      const cardRes = queryFactCards(index, q);
      assert.deepEqual(
        cardRes.cards,
        [],
        `queryFactCards(${JSON.stringify(q)}) should return 0 noise cards, got ${JSON.stringify(cardRes.cards.map((c) => c.slug))}`,
      );
      const cbRes = queryCookbookEntries(cookbook, q, { activeEnginePatch: "1.0" });
      assert.deepEqual(
        cbRes,
        [],
        `queryCookbookEntries(${JSON.stringify(q)}) should return 0 noise entries, got ${JSON.stringify(cbRes.map((e) => e.slug))}`,
      );
    }
  });

  it("consumes longest-first Chinese aliases so compound terms do not leak shorter generic substrings", () => {
    const esRes = queryFactCards(index, "能量护盾");
    assert.equal(esRes.cards[0]?.slug, "energy_shield_chaos_2x_and_bleed_poison_bypass");

    const armourBreakRes = queryFactCards(index, "护甲破坏");
    assert.equal(armourBreakRes.cards[0]?.slug, "armour_formula_and_before_resistances");

    const whittlingRes = queryFactCards(index, "削切预兆");
    assert.equal(
      whittlingRes.cards[0]?.slug,
      "crafting_omens_sinistral_dextral_whittling_catalysing",
    );
    assert.equal(
      whittlingRes.normalizedQuery.includes(" omen"),
      false,
      `Expected compound alias '削切预兆' not to expand generic '预兆' -> 'omen': ${whittlingRes.normalizedQuery}`,
    );
  });

  it("resolves all 4 dedicated PoE2 1.0 mechanics cards in EN and ZH without leaking unrelated Energy Shield cards", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["Necrotic Poison", "necrotic_poison_1_0"],
      ["坏死中毒", "necrotic_poison_1_0"],
      ["坏死剧毒", "necrotic_poison_1_0"],
      ["Decay", "decay_debuff_1_0"],
      ["衰败", "decay_debuff_1_0"],
      ["Gas Cloud", "gas_cloud_1_0_mechanics"],
      ["毒气云", "gas_cloud_1_0_mechanics"],
      ["maximum Power Charges", "maximum_charges_1_0_tree_cap"],
      ["maximum Frenzy Charges", "maximum_charges_1_0_tree_cap"],
      ["maximum Endurance Charges", "maximum_charges_1_0_tree_cap"],
      ["最大能量球", "maximum_charges_1_0_tree_cap"],
    ];

    for (const [query, expectedSlug] of cases) {
      const res = queryFactCards(index, query, { limit: 5 });
      assert.equal(res.patch, "1.0.0");
      assert.equal(
        res.cards[0]?.slug,
        expectedSlug,
        `Expected query ${JSON.stringify(query)} to rank '${expectedSlug}' #1, got ${JSON.stringify(res.cards.map((c) => c.slug))}`,
      );
      if (expectedSlug === "maximum_charges_1_0_tree_cap") {
        assert.equal(
          res.cards.some((c) => c.slug === "energy_shield_chaos_2x_and_bleed_poison_bypass"),
          false,
          `Expected query ${JSON.stringify(query)} not to return Energy Shield card`,
        );
      }
    }
  });

  it("validates Item Rarity (IIR) and Trial of the Sekhemas 1.0 fact cards against schema, provenance, and EN/ZH #1 ranking", () => {
    const rawText = fs.readFileSync(path.join(ASSETS_DATA_DIR, "mechanics_facts.json"), "utf8");
    const rawParsed: unknown = JSON.parse(rawText);
    assert.ok(Array.isArray(rawParsed));
    assert.equal(rawParsed.length, 71);

    const targetSlugs = [
      "item_rarity_currency_and_negative_iir",
      "sekhemas_honour_resistance_and_relics",
    ] as const;

    for (const slug of targetSlugs) {
      const rawCard: unknown = rawParsed.find(
        (item: unknown) =>
          typeof item === "object" &&
          item !== null &&
          Object.hasOwn(item, "slug") &&
          Reflect.get(item, "slug") === slug,
      );
      assert.ok(rawCard !== undefined, `missing SSOT card '${slug}' in mechanics_facts.json`);
      const validated = FactCardSchema.parse(rawCard);
      assert.equal(validated.patch_verified, "1.0.0");
      assert.equal(
        FACT_CARD_PROVENANCE_RE.test(validated.source_ref.trim()),
        true,
        `source_ref for '${slug}' must satisfy FACT_CARD_PROVENANCE_RE`,
      );
      const parsedCard = index.cards.find((c) => c.slug === slug);
      assert.ok(parsedCard !== undefined);
      const provenance = classifyFactProvenance(parsedCard);
      assert.notEqual(provenance.trust, "unverified");
    }

    const rankingCases: ReadonlyArray<readonly [string, string]> = [
      ["item rarity", "item_rarity_currency_and_negative_iir"],
      ["negative rarity", "item_rarity_currency_and_negative_iir"],
      ["negative iir", "item_rarity_currency_and_negative_iir"],
      ["物品稀有度", "item_rarity_currency_and_negative_iir"],
      ["负稀有度", "item_rarity_currency_and_negative_iir"],
      ["sekhemas", "sekhemas_honour_resistance_and_relics"],
      ["honour resistance", "sekhemas_honour_resistance_and_relics"],
      ["zarokh relic", "sekhemas_honour_resistance_and_relics"],
      ["丝克玛", "sekhemas_honour_resistance_and_relics"],
      ["荣誉抗性", "sekhemas_honour_resistance_and_relics"],
    ];

    for (const [query, expectedSlug] of rankingCases) {
      const res = queryFactCards(index, query, { limit: 5 });
      assert.equal(res.patch, "1.0.0");
      assert.equal(
        res.cards[0]?.slug,
        expectedSlug,
        `Expected query ${JSON.stringify(query)} to rank '${expectedSlug}' #1, got ${JSON.stringify(res.cards.map((c) => c.slug))}`,
      );
    }

    // Compound Chinese alias '荣誉抗性' must not leak generic '抗性' -> 'resistance overcap'.
    const honourRes = queryFactCards(index, "荣誉抗性", { limit: 5 });
    assert.equal(
      honourRes.normalizedQuery.includes("overcap"),
      false,
      `Expected compound alias '荣誉抗性' not to expand generic '抗性': ${honourRes.normalizedQuery}`,
    );
  });

  it("preserves 100% recall across every shipped SSOT card by slug and primary tag", () => {
    for (const card of index.cards) {
      const bySlug = queryFactCards(index, card.slug, { limit: 5 });
      assert.equal(
        bySlug.cards[0]?.slug,
        card.slug,
        `Card '${card.slug}' must rank #1 when queried by exact slug`,
      );
      const primaryTag = card.tags[0];
      if (primaryTag !== undefined && primaryTag.trim().length >= 2) {
        const byTag = queryFactCards(index, primaryTag, { limit: 10 });
        assert.ok(
          byTag.cards.some((c) => c.slug === card.slug),
          `Card '${card.slug}' must remain retrievable by primary tag '${primaryTag}'`,
        );
      }
    }
  });

  it("does not double-score CJK reference entries on exact nameZh plus substring alias or partial nameZh plus partial alias", () => {
    const refIndex = buildPoe2ReferenceIndex({
      schemaVersion: 1,
      patch: "1.0.0",
      entries: [
        {
          kind: "keyword",
          slug: "kw_high_mana_primary",
          name: "High Mana Primary",
          nameZh: "高魔",
          summary: "Primary exact CJK keyword entry without substring alias.",
          source: "poe2db_1_0",
        },
        {
          kind: "keyword",
          slug: "kw_high_mana_with_alias",
          name: "High Mana Alias",
          nameZh: "高魔",
          aliases: ["高魔力"],
          summary: "Exact CJK keyword entry whose alias also contains the exact query.",
          source: "poe2db_1_0",
        },
        {
          kind: "keyword",
          slug: "kw_revealing_weaknesses",
          name: "Revealing Weaknesses",
          nameZh: "揭露弱点",
          aliases: ["揭示弱点"],
          summary: "Partial CJK nameZh and partial alias both contain the query.",
          source: "poe2db_1_0",
        },
        {
          kind: "keyword",
          slug: "kw_weakness",
          name: "Weakness",
          nameZh: "弱点",
          summary: "Exact CJK keyword entry for Weakness.",
          source: "poe2db_1_0",
        },
      ],
    });

    // Exact nameZh hit must not stack +170 partial-alias points to jump ahead of an earlier exact nameZh hit.
    const highManaHits = queryReferenceEntries(refIndex, "高魔", { limit: 5 });
    assert.deepEqual(
      highManaHits.map((e) => e.slug),
      ["kw_high_mana_primary", "kw_high_mana_with_alias"],
    );

    // Partial nameZh + partial alias must not double-stack (190 + 170 = 360) above an exact nameZh match (260).
    const weaknessHits = queryReferenceEntries(refIndex, "弱点", { limit: 5 });
    assert.deepEqual(
      weaknessHits.map((e) => e.slug),
      ["kw_weakness", "kw_revealing_weaknesses"],
    );
  });
});
