// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadAffinityCatalogFromDir } from "@pob4agents/game-store";
import { readTrade2RealmDocs } from "../src/trade/meta_store.js";
import { parseStatFilterSpec } from "../src/trade/stat_filter_spec.js";
import { indexTrade2StatCatalog } from "../src/trade/stat_options.js";
import { searchTrade2StatCatalog } from "../src/trade/stat_search_helpers.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(THIS_DIR, "..", "..", "..", "..");
const ASSETS_DATA_DIR = path.join(POE2_ROOT, "assets", "data");
const TRADE2_META_DIR = path.join(ASSETS_DATA_DIR, "trade2_meta");

describe("Affinity tri-realm Trade2 stat|option mapping", () => {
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
