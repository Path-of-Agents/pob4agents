// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { parseAffinityCatalog, parseFactCards } from "@pob4agents/game-data";
import {
  GameDataStore,
  loadAffinityCatalog,
  loadAffinityCatalogFromDir,
} from "@pob4agents/game-store";
import { CookbookRuntimeBundleSchema, Poe2ReferenceBundleSchema } from "@pob4agents/schema";
import {
  isBundledSsotDataDir,
  parseAffinityCatalogFast,
  parseCookbookRuntimeBundleFast,
  parsePoe2ReferenceBundleFast,
} from "../src/ssot_fast_load.js";

function writeGzipJson(filePath: string, payload: unknown): void {
  fs.writeFileSync(filePath, zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8")));
}

describe("@pob4agents/game-store SSOT fast-load and external Zod enforcement", () => {
  it("loads built-in SSOT bundles via fast path with exact parity against full Zod schemas", () => {
    const store = new GameDataStore();
    assert.equal(isBundledSsotDataDir(store.dataDir, store.assets), true);

    const refIndex = store.getReferenceIndex();
    const rawRef: unknown = JSON.parse(
      zlib
        .gunzipSync(fs.readFileSync(path.join(store.dataDir, "poe2db_reference.json.gz")))
        .toString("utf8"),
    );
    const zodRef = Poe2ReferenceBundleSchema.parse(rawRef);
    assert.equal(refIndex.entries.length, zodRef.entries.length);
    assert.equal(refIndex.patch, zodRef.patch);

    const cookbook = store.getCookbookBundle();
    const rawCookbook: unknown = JSON.parse(
      zlib
        .gunzipSync(fs.readFileSync(path.join(store.dataDir, "mechanics_cookbook.json.gz")))
        .toString("utf8"),
    );
    const zodCookbook = CookbookRuntimeBundleSchema.parse(rawCookbook);
    assert.deepEqual(cookbook, zodCookbook);

    const facts = store.getFactCardIndex();
    const rawFacts = fs.readFileSync(path.join(store.dataDir, "mechanics_facts.json"), "utf8");
    assert.deepEqual(facts.cards, parseFactCards(rawFacts));

    const affinity = loadAffinityCatalog();
    const rawAffinity: unknown = JSON.parse(
      zlib
        .gunzipSync(fs.readFileSync(path.join(store.dataDir, "affinity_catalog.json.gz")))
        .toString("utf8"),
    );
    assert.deepEqual(affinity.catalog, parseAffinityCatalog(rawAffinity));
  });

  it("enforces full runtime Zod validation on external/custom data directories", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-custom-ssot-zod-"));
    try {
      assert.equal(isBundledSsotDataDir(tmpDir, null), false);

      // 1. Valid top-level shape, invalid duplicate/malformed nested reference entry -> Zod must reject.
      writeGzipJson(path.join(tmpDir, "poe2db_reference.json.gz"), {
        schemaVersion: 1,
        patch: "1.0.0",
        entries: [
          {
            kind: "keyword",
            slug: "dup_slug",
            name: "First",
            summary: "Valid summary text here",
            source: "poe2db_1_0",
          },
          {
            kind: "keyword",
            slug: "dup_slug",
            name: "Second",
            summary: "Duplicate slug must fail Zod superRefine",
            source: "poe2db_1_0",
          },
        ],
      });
      const refStore = new GameDataStore({ dataDir: tmpDir });
      assert.throws(() => refStore.getReferenceIndex(), /Duplicate PoE2 reference slug/);

      // 2. Valid top-level shape, invalid cookbook nested entry -> Zod must reject.
      writeGzipJson(path.join(tmpDir, "mechanics_cookbook.json.gz"), {
        schemaVersion: 1,
        generatedFrom: "custom-test",
        counts: { total: 1, active: 1, needsReverify: 0, upstreamFixed: 0, retired: 0 },
        entries: [
          {
            slug: "INVALID UPPERCASE SLUG",
            title: "Bad",
            summary: "Bad",
            status: "active",
            triggers: {},
          },
        ],
        archived: [],
      });
      const cbStore = new GameDataStore({ dataDir: tmpDir });
      assert.throws(() => cbStore.getCookbookBundle());

      // 3. Invalid external mechanics_facts.json -> full provenance/Zod check must reject.
      fs.writeFileSync(
        path.join(tmpDir, "mechanics_facts.json"),
        JSON.stringify([
          {
            slug: "bad_fact",
            title: "Bad Fact",
            category: "defence",
            tags: ["armour"],
            poe1_or_stale_trap: "trap",
            poe2_live_rule: "rule",
            formula_expr: "x",
            source_ref: "unverifiable-random-blog",
            patch_verified: "1.0.0",
          },
        ]),
        "utf8",
      );
      const factStore = new GameDataStore({ dataDir: tmpDir });
      assert.throws(() => factStore.getFactCardIndex(), /sourceRef|provenance/i);

      // 4. Invalid external affinity_catalog.json.gz -> full Zod + regex check must reject.
      writeGzipJson(path.join(tmpDir, "affinity_catalog.json.gz"), {
        version: "1.0.0",
        source: "custom",
        equippedRuleEn: "rule",
        equippedRuleCn: "规则",
        entries: [
          {
            statId: "not_a_valid_affinity_stat_id",
            key: "bad",
            tier: "lesser",
            requiredTags: ["Fire"],
            thresholds: [],
            conflictFlags: [],
          },
        ],
      });
      assert.throws(() => loadAffinityCatalogFromDir(tmpDir), /Invalid affinity_catalog/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("falls back to full Zod when top-level shape is malformed even with trustedSsot=true", () => {
    assert.throws(() => parsePoe2ReferenceBundleFast({ schemaVersion: 2 }, true));
    assert.throws(() => parseCookbookRuntimeBundleFast({ schemaVersion: 99 }, true));
    assert.throws(() => parseAffinityCatalogFast({ version: "" }, true));
  });
});
