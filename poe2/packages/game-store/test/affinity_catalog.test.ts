// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { AFFINITY_TAGS } from "@pob4agents/schema";
import { clearAffinityCatalogCache, loadAffinityCatalogFromDir } from "../src/affinity_catalog.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(THIS_DIR, "..", "..", "..", "..");
const ASSETS_DATA_DIR = path.join(POE2_ROOT, "assets", "data");

describe("Affinity catalog integrity and tri-realm grant line lookup", () => {
  it("loads all 97 official Affinity entries with valid tiers, tags, and thresholds", () => {
    clearAffinityCatalogCache();
    const index = loadAffinityCatalogFromDir(ASSETS_DATA_DIR);
    assert.equal(index.catalog.entries.length, 97);

    const byTier = { lesser: 0, moderate: 0, greater: 0 };
    const seenIds = new Set<string>();
    const seenTags = new Set<string>();

    for (const entry of index.catalog.entries) {
      assert.equal(seenIds.has(entry.statId), false, `duplicate statId ${entry.statId}`);
      seenIds.add(entry.statId);
      byTier[entry.tier] += 1;

      const expectedThresholds = entry.tier === "lesser" ? 3 : entry.tier === "moderate" ? 5 : 7;
      assert.equal(
        entry.thresholds.length,
        expectedThresholds,
        `${entry.nameEn} expected ${expectedThresholds} thresholds`,
      );
      for (let i = 0; i < entry.thresholds.length; i += 1) {
        assert.equal(entry.thresholds[i]?.minItems, i + 1);
      }
      for (const tag of entry.requiredTags) {
        seenTags.add(tag);
      }
    }

    assert.equal(byTier.lesser, 19);
    assert.equal(byTier.moderate, 59);
    assert.equal(byTier.greater, 19);
    assert.equal(seenTags.size, AFFINITY_TAGS.length);
  });

  it("resolves EN, CN, TW grant lines and compound statIds via Map + foldHan lookup", () => {
    const index = loadAffinityCatalogFromDir(ASSETS_DATA_DIR);

    const molten = index.lookupByStatId("explicit.stat_2541588780|1");
    assert.ok(molten !== null);
    assert.equal(molten.nameEn, "Greater Molten Affinity");
    assert.equal(molten.tier, "greater");
    assert.deepEqual(molten.requiredTags, ["Fire"]);
    assert.ok(molten.conflictFlags.includes("ignore_fire_res_at_5"));

    assert.equal(index.lookupByText("Grants Greater Molten Affinity")?.statId, molten.statId);
    assert.equal(index.lookupByText("获得 Greater Molten Affinity")?.statId, molten.statId);
    assert.equal(index.lookupByText("賦予Greater Molten Affinity")?.statId, molten.statId);
    assert.equal(index.lookupByText("赋予 Greater Molten Affinity")?.statId, molten.statId);
    assert.equal(index.lookupByText("Greater Molten Affinity")?.statId, molten.statId);
    assert.equal(index.lookupByText("constructor"), null);
    assert.equal(index.lookupByText("__proto__"), null);
    assert.equal(index.lookupByStatId("toString"), null);
  });
});
