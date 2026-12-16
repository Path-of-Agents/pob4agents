// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { AFFINITY_TAGS } from "@pob4agents/schema";
import {
  clearAffinityCatalogCache,
  indexTrade2StatCatalog,
  loadAffinityCatalogFromDir,
  parseStatFilterSpec,
  readTrade2RealmDocs,
  searchTrade2StatCatalog,
} from "../src/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(THIS_DIR, "..", "..", "..", "..");
const ASSETS_DATA_DIR = path.join(POE2_ROOT, "assets", "data");
const TRADE2_META_DIR = path.join(POE2_ROOT, "tools", "data-pipeline", "fixtures", "trade2_meta");

describe("Affinity catalog integrity and tri-realm Trade2 stat|option mapping", () => {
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

  it("matches all 97 Affinity compound stat|option IDs offline across intl, cn, and tw catalogs", () => {
    const index = loadAffinityCatalogFromDir(ASSETS_DATA_DIR);
    const intlDocs = readTrade2RealmDocs(TRADE2_META_DIR, "intl");
    const cnDocs = readTrade2RealmDocs(TRADE2_META_DIR, "cn");
    const twDocs = readTrade2RealmDocs(TRADE2_META_DIR, "tw");
    assert.ok(intlDocs !== null && cnDocs !== null && twDocs !== null);

    const intlCatalog = indexTrade2StatCatalog(intlDocs.stats, intlDocs.stats);
    const cnCatalog = indexTrade2StatCatalog(cnDocs.stats, intlDocs.stats);
    const twCatalog = indexTrade2StatCatalog(twDocs.stats, intlDocs.stats);

    for (const entry of index.catalog.entries) {
      assert.equal(
        intlCatalog.byId.get(entry.statId)?.filterMode,
        "compound_id",
        `intl missing ${entry.statId}`,
      );
      assert.equal(
        cnCatalog.byId.get(entry.statId)?.filterMode,
        "compound_id",
        `cn missing ${entry.statId}`,
      );
      assert.equal(
        twCatalog.byId.get(entry.statId)?.filterMode,
        "compound_id",
        `tw fallback missing ${entry.statId}`,
      );
    }

    const searchHits = searchTrade2StatCatalog(intlCatalog, "Greater Molten Affinity", {
      compoundOnly: true,
      limit: 5,
    });
    assert.equal(searchHits[0]?.id, "explicit.stat_2541588780|1");

    const parsedById = parseStatFilterSpec("explicit.stat_3850797892|33", intlCatalog);
    assert.equal(parsedById.id, "explicit.stat_3850797892|33");

    const parsedByCnText = parseStatFilterSpec("获得 Greater Molten Affinity", cnCatalog);
    assert.equal(parsedByCnText.id, "explicit.stat_2541588780|1");
  });
});
