// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { getCachedGzReadCount, readCachedJsonFileSync } from "../src/gz_json_cache.js";
import {
  clearGameDataStoreCache,
  GameDataStore,
  groundBatchQuery,
  groundQuery,
} from "../src/index.js";

describe("ground phrase confidence threshold, multi-word queries, gz cache limits, and PoE2 1.0 Vampiric Shrine card", () => {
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

  it("resolves long multi-word (>2 tokens) real mechanics queries with hit=true", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["Armour applies before Elemental Resistances", "armour_formula_and_before_resistances"],
      ["Damage Conversion Two-Step Rule", "damage_conversion_two_step"],
      ["Passive Block Base Cap", "passive_block_cap_50_and_active_block"],
      ["Player Base Critical Hit Damage", "base_crit_damage_bonus_100"],
    ];
    for (const [query, expectedSlug] of cases) {
      const single = groundQuery(query, { store });
      assert.ok(single.count >= 1, `expected groundQuery(${JSON.stringify(query)}) to hit`);
      assert.ok(
        single.cards.some((c) => c.slug === expectedSlug),
        `expected ${expectedSlug} for ${JSON.stringify(query)}, got ${JSON.stringify(single.cards.map((c) => c.slug))}`,
      );
      const batch = groundBatchQuery([query], { store });
      assert.equal(batch.hitQueryCount, 1, `expected batch hit for ${JSON.stringify(query)}`);
      assert.equal(batch.results[0]?.hit, true);
      assert.ok(batch.results[0]?.cardSlugs.includes(expectedSlug));
    }
  });

  it("enforces maxOutputLength identically regardless of gz cache order and clears on clearGameDataStoreCache()", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gz-cache-limit-"));
    try {
      const payload = JSON.stringify({ payload: "x".repeat(2048), nested: { flag: true } });
      const gzA = path.join(tmp, "a.json.gz");
      const gzB = path.join(tmp, "b.json.gz");
      fs.writeFileSync(gzA, zlib.gzipSync(Buffer.from(payload, "utf8")));
      fs.writeFileSync(gzB, zlib.gzipSync(Buffer.from(payload, "utf8")));

      // Order 1: unlimited read first (populates cache), then tiny maxOutputLength -> MUST still throw
      const fullA = readCachedJsonFileSync(gzA);
      assert.ok(typeof fullA === "object" && fullA !== null);
      assert.equal(Object.isFrozen(fullA), true);
      assert.throws(() => readCachedJsonFileSync(gzA, { maxOutputLength: 64 }));

      // Order 2: tiny maxOutputLength first -> throws, then unlimited read succeeds
      assert.throws(() => readCachedJsonFileSync(gzB, { maxOutputLength: 64 }));
      const fullB = readCachedJsonFileSync(gzB);
      assert.ok(typeof fullB === "object" && fullB !== null);

      // clearGameDataStoreCache() clears GZ_JSON_CACHE so next read performs a fresh gunzipSync
      const readsBeforeClear = getCachedGzReadCount();
      readCachedJsonFileSync(gzA);
      assert.equal(getCachedGzReadCount(), readsBeforeClear);
      clearGameDataStoreCache();
      readCachedJsonFileSync(gzA);
      assert.equal(getCachedGzReadCount(), readsBeforeClear + 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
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
