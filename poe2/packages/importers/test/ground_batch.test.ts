// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import {
  GameDataStore,
  groundBatchQuery,
  MAX_GROUND_BATCH_QUERIES,
  normalizeGroundBatchQueries,
} from "@pob4agents/importers";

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
    const allMiss = groundBatchQuery(["qzxv_missing_alpha", "qzxv_missing_beta"], {
      store,
      activeEnginePatch: "0.5",
    });
    assert.equal(allMiss.ok, true);
    assert.equal(allMiss.count, 0);
    assert.equal(allMiss.cookbookCount, 0);
    assert.equal(allMiss.hitQueryCount, 0);
    assert.equal(allMiss.missQueryCount, 2);
    assert.deepEqual(allMiss.missedQueries, ["qzxv_missing_alpha", "qzxv_missing_beta"]);

    const driftBatch = groundBatchQuery(["armour mitigation", "deflection"], {
      store,
      activeEnginePatch: "1.0",
      limit: 2,
    });
    assert.equal(driftBatch.activeEnginePatch, "1.0");
    assert.ok(driftBatch.cards.some((c) => c.reviewBadge === "[待复核]"));
  });

  it("applies fair round-robin capping across queries when maxTotalCards is reached", () => {
    const res = groundBatchQuery(["armour", "spirit", "block"], {
      store,
      limit: 5,
      maxTotalCards: 3,
    });
    assert.equal(res.count, 3);
    assert.ok(res.totalUniqueCards >= 3);
    if (res.totalUniqueCards > 3) {
      assert.equal(res.truncated, true);
    }
    const mergedSlugSet = new Set(res.cards.map((c) => c.slug));
    // Every hitting query's top card is preserved under round-robin capping.
    for (const item of res.results) {
      const topSlug = item.cardSlugs[0];
      if (topSlug !== undefined) {
        assert.ok(
          mergedSlugSet.has(topSlug),
          `Expected top card '${topSlug}' for query '${item.query}' to survive capping`,
        );
      }
    }
  });
});
