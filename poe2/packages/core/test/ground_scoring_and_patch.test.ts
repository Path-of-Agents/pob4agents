// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import {
  buildFactCardIndex,
  parseFactCards,
  queryCookbookEntries,
  queryFactCards,
} from "@pob4agents/core";
import { CookbookRuntimeBundleSchema } from "@pob4agents/schema";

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

describe("@pob4agents/core ground default patch alignment and noise rejection", () => {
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
});
