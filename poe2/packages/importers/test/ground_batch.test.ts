// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { GameDataStore, groundBatchQuery, MAX_GROUND_BATCH_QUERIES } from "@pob4agents/importers";
import { normalizeGroundBatchQueries } from "../src/game_data/ground_query.js";

describe("@pob4agents/importers shared batch grounding (groundBatchQuery)", () => {
  const store = new GameDataStore();

  it("normalizes, trims, and deduplicates queries preserving first-seen order", () => {
    const out = normalizeGroundBatchQueries([
      "  armour  ",
      "Armour",
      "armour   break",
      "ARMOUR BREAK",
      "spirit",
    ]);
    assert.deepEqual(out, ["armour", "armour   break", "spirit"]);
  });

  it("rejects empty arrays, blank queries, and batches exceeding MAX_GROUND_BATCH_QUERIES", () => {
    assert.throws(
      () => normalizeGroundBatchQueries([]),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    assert.throws(
      () => normalizeGroundBatchQueries(["armour", "   "]),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    const overLimit = Array.from({ length: MAX_GROUND_BATCH_QUERIES + 1 }, (_, i) => `term-${i}`);
    assert.throws(
      () => normalizeGroundBatchQueries(overLimit),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
  });

  it("deduplicates overlapping cards, cookbook entries, and warnings while tracking per-query hit/miss", () => {
    const res = groundBatchQuery(
      ["armour", "护甲", "glacial bolt", "雨淞", "qzxv_unmodeled_topic", "Armour"],
      { store, limit: 5, activeEnginePatch: "0.5" },
    );

    assert.equal(res.ok, true);
    assert.equal(res.game, "poe2");
    assert.equal(res.patch, "1.0.0");
    assert.equal(res.batch, true);
    assert.equal(res.activeEnginePatch, "0.5");
    assert.equal(res.inputQueryCount, 6);
    assert.equal(res.queryCount, 5);
    assert.deepEqual(res.queries, [
      "armour",
      "护甲",
      "glacial bolt",
      "雨淞",
      "qzxv_unmodeled_topic",
    ]);
    assert.equal(res.hitQueryCount, 4);
    assert.equal(res.missQueryCount, 1);
    assert.deepEqual(res.missedQueries, ["qzxv_unmodeled_topic"]);
    assert.equal(res.results.length, 5);
    assert.equal(res.results[4]?.hit, false);
    assert.equal(res.results[4]?.cardCount, 0);
    assert.equal(res.results[4]?.cookbookCount, 0);

    // Merged cards and cookbook entries have strictly unique canonical slugs.
    const cardSlugs = res.cards.map((c) => c.slug.toLowerCase());
    assert.equal(cardSlugs.length, new Set(cardSlugs).size);
    assert.equal(res.count, res.cards.length);
    assert.ok(cardSlugs.includes("armour_formula_and_before_resistances"));

    const cookbookSlugs = res.cookbookEntries.map((e) => e.slug.toLowerCase());
    assert.equal(cookbookSlugs.length, new Set(cookbookSlugs).size);
    assert.equal(res.cookbookCount, res.cookbookEntries.length);
    assert.ok(cookbookSlugs.includes("glacial-bolt-crystal-overlap-500ms"));
    assert.ok(cookbookSlugs.includes("verglas-ice-crystal-extra-cold"));
  });

  it("handles all-miss batches cleanly and propagates 1.0 drift review badges", () => {
    const allMiss = groundBatchQuery(
      ["qzxv_missing_alpha", "Quantum Banana Exploder", "Nonexistent 1.0 Mechanic XYZ"],
      {
        store,
        activeEnginePatch: "1.0",
      },
    );
    assert.equal(allMiss.ok, true);
    assert.equal(allMiss.patch, "1.0.0");
    assert.equal(allMiss.count, 0);
    assert.equal(allMiss.cookbookCount, 0);
    assert.equal(allMiss.referenceCount, 0);
    assert.equal(allMiss.hitQueryCount, 0);
    assert.equal(allMiss.missQueryCount, 3);
    assert.deepEqual(allMiss.missedQueries, [
      "qzxv_missing_alpha",
      "Quantum Banana Exploder",
      "Nonexistent 1.0 Mechanic XYZ",
    ]);

    const verifiedBatch = groundBatchQuery(["armour mitigation", "deflection"], {
      store,
      activeEnginePatch: "1.0",
      limit: 2,
    });
    assert.equal(verifiedBatch.activeEnginePatch, "1.0");
    assert.equal(
      verifiedBatch.cards.some((c) => c.reviewBadge === "[待复核]"),
      false,
    );

    const tmpLegacy = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-batch-legacy-055-"));
    try {
      const legacyCards = [
        {
          slug: "armour_formula_and_before_resistances",
          title: "Armour Mitigation Formula (10x Hit)",
          category: "defence",
          tags: ["armour", "mitigation"],
          poe1_or_stale_trap: "Using PoE1 5x divisor",
          poe2_live_rule: "Legacy 0.5.5 fixture",
          formula_expr: "DR = A / (A + 10 * Hit)",
          source_ref: "PoB2 Modules/Data.lua",
          patch_verified: "0.5.5",
        },
        {
          slug: "deflection_0_5_formula",
          title: "Deflection Formula",
          category: "defence",
          tags: ["deflection", "deflect"],
          poe1_or_stale_trap: "Spell Suppression",
          poe2_live_rule: "Legacy 0.5.5 fixture",
          formula_expr: "Base = 40%",
          source_ref: "PoB2 Data/Misc.lua",
          patch_verified: "0.5.5",
        },
      ];
      fs.writeFileSync(
        path.join(tmpLegacy, "mechanics_facts.json"),
        JSON.stringify(legacyCards),
        "utf8",
      );
      const legacyStore = new GameDataStore({ dataDir: tmpLegacy });
      const driftBatch = groundBatchQuery(["armour mitigation", "deflection"], {
        store: legacyStore,
        activeEnginePatch: "1.0",
        limit: 2,
      });
      assert.equal(driftBatch.activeEnginePatch, "1.0");
      assert.ok(driftBatch.cards.some((c) => c.reviewBadge === "[待复核]"));
    } finally {
      fs.rmSync(tmpLegacy, { recursive: true, force: true });
    }
  });

  it("orders merged cards in round-robin rank order and preserves explicit null activeEnginePatch", () => {
    const full = groundBatchQuery(["armour", "spirit", "block"], {
      store,
      limit: 5,
      activeEnginePatch: null,
    });
    assert.equal(full.activeEnginePatch, null);
    const rank0Slugs = full.results
      .map((item) => item.cardSlugs[0])
      .filter((slug): slug is string => slug !== undefined);
    const uniqueRank0 = Array.from(new Set(rank0Slugs));
    const headSlugs = full.cards.slice(0, uniqueRank0.length).map((c) => c.slug);
    assert.deepEqual(headSlugs, uniqueRank0);

    const capped = groundBatchQuery(["armour", "spirit", "block"], {
      store,
      limit: 5,
      maxTotalCards: 3,
    });
    assert.equal(capped.count, 3);
    assert.ok(capped.totalUniqueCards >= 3);
    if (capped.totalUniqueCards > 3) {
      assert.equal(capped.truncated, true);
    }
    const mergedSlugSet = new Set(capped.cards.map((c) => c.slug));
    // Every hitting query's top card is preserved under round-robin capping,
    // and per-query cardSlugs/cardCount stay strictly consistent with delivered cards.
    let sawOmitted = false;
    for (const item of capped.results) {
      assert.equal(item.cardCount, item.cardSlugs.length);
      for (const slug of item.cardSlugs) {
        assert.ok(
          mergedSlugSet.has(slug),
          `Expected reconciled slug '${slug}' for query '${item.query}' to exist in delivered cards`,
        );
      }
      if ((item.omittedCardCount ?? 0) > 0) {
        sawOmitted = true;
        assert.equal(item.hit, true);
      }
      const topSlug = item.cardSlugs[0];
      if (topSlug !== undefined) {
        assert.ok(
          mergedSlugSet.has(topSlug),
          `Expected top card '${topSlug}' for query '${item.query}' to survive capping`,
        );
      }
    }
    if (capped.totalUniqueCards > 3) {
      assert.equal(sawOmitted, true);
    }
  });
});
