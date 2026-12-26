// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameDataStore, groundBatchQuery, groundQuery } from "../src/index.js";

describe("ground phrase confidence threshold and PoE2 1.0 Vampiric Shrine card", () => {
  const store = new GameDataStore();

  it("downgrades scattered body-only co-occurrence ('Storm Caster') to relatedCandidates with hit=false", () => {
    const single = groundQuery("Storm Caster", { store });
    assert.equal(single.count, 0);
    assert.deepEqual(single.cards, []);
    assert.ok(
      single.relatedCandidates?.some((c) => c.slug === "crafting_tier_numbering_t1_is_best"),
      `expected crafting_tier_numbering_t1_is_best in relatedCandidates, got ${JSON.stringify(single.relatedCandidates)}`,
    );

    const batch = groundBatchQuery(["Storm Caster"], { store });
    assert.equal(batch.hitQueryCount, 0);
    assert.equal(batch.missQueryCount, 1);
    assert.equal(batch.results[0]?.hit, false);
    assert.equal(batch.results[0]?.cardCount, 0);
    assert.deepEqual(batch.results[0]?.cardSlugs, []);
    assert.ok(
      batch.results[0]?.relatedCandidates?.some(
        (c) => c.slug === "crafting_tier_numbering_t1_is_best",
      ),
    );
  });

  it("resolves PoE2 1.0 Vampiric Shrine and Shrine queries in EN and CN with hit=true", () => {
    for (const q of ["Vampiric Shrine", "吸血神殿", "吸血神龛", "Shrine Buffs"]) {
      const single = groundQuery(q, { store });
      assert.ok(single.count >= 1, `expected groundQuery(${JSON.stringify(q)}) to hit`);
      assert.equal(
        single.cards[0]?.slug,
        "shrine_buffs_and_vampiric_shrines_1_0",
        `expected shrine card #1 for ${JSON.stringify(q)}, got ${JSON.stringify(single.cards.map((c) => c.slug))}`,
      );

      const batch = groundBatchQuery([q], { store });
      assert.equal(batch.hitQueryCount, 1, `expected batch hit for ${JSON.stringify(q)}`);
      assert.equal(batch.results[0]?.hit, true);
      assert.ok(batch.results[0]?.cardSlugs.includes("shrine_buffs_and_vampiric_shrines_1_0"));
    }
  });
});
