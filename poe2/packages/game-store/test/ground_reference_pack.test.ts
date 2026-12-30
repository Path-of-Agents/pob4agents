// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { gzipSync } from "node:zlib";
import { getGameDataStore, groundBatchQuery, groundQuery } from "../src/index.js";

const entry = {
  kind: "skill",
  slug: "pack_fixture",
  name: "Kalguuran Standard",
  nameZh: "卡爾葛之律",
  aliases: ["卡古兰战旗"],
  entityId: "CulturalBannerKalguurPlayer",
  summary: "Reference example; no simulation claim.",
  coverage: "reference",
  source: "poe2db_1_0",
  sourcePatch: "1.0",
  sourceUrl: "https://poe2db.tw/tw/Kalguuran_Standard",
};
const pack = { schemaVersion: 1, patch: "1.0.0", engineRef: "a".repeat(40), entries: [entry] };
const assetsDir = path.resolve(import.meta.dirname, "..", "..", "..", "..", "assets");

it("loads exact optional EN/CN/TW and ID matches, refreshes without a new store, and preserves batch integrity", () => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-pack-"));
  const file = path.join(runtimeDir, "ground-reference-pack.json.gz");
  const store = getGameDataStore({ assetsDir, runtimeDir });
  try {
    const core = groundQuery("Mageblood", { store }).referenceEntries;
    const missing = groundQuery("卡爾葛之律", { store });
    assert.equal(missing.referenceCount, 0);
    fs.writeFileSync(file, gzipSync(JSON.stringify(pack)));
    for (const query of [
      "卡爾葛之律",
      "卡尔葛之律",
      "卡古兰战旗",
      "Kalguuran Standard",
      "CulturalBannerKalguurPlayer",
    ]) {
      const hit = groundQuery(query, { store, referenceLimit: 1 });
      assert.equal(hit.referenceEntries[0]?.entityId, entry.entityId);
      assert.equal(hit.referenceEntries[0]?.coverage, "reference");
      assert.equal(hit.query, query);
    }
    assert.deepEqual(groundQuery("Mageblood", { store }).referenceEntries, core);
    assert.equal(groundQuery("卡爾葛之律", { store, category: "unique" }).referenceCount, 0);
    assert.equal(groundQuery("卡爾葛之律", { store, patch: "0.5.5" }).referenceCount, 0);
    const batch = groundBatchQuery(["卡爾葛之律", "Kalguuran Standard"], { store });
    assert.equal(batch.hitQueryCount, 2);
    assert.equal(
      batch.referenceEntries.filter((item) => item.entityId === entry.entityId).length,
      1,
    );
    fs.writeFileSync(
      file,
      gzipSync(
        JSON.stringify({ ...pack, entries: [{ ...entry, summary: "Updated reference example." }] }),
      ),
    );
    assert.equal(
      groundQuery("卡爾葛之律", { store }).referenceEntries[0]?.summary,
      "Updated reference example.",
    );
    fs.unlinkSync(file);
    assert.equal(groundQuery("卡爾葛之律", { store }).referenceCount, 0);
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});

it("ignores malformed, duplicate, wrong-family and oversized optional packs and preserves the core results", () => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-invalid-"));
  const file = path.join(runtimeDir, "ground-reference-pack.json.gz");
  const store = getGameDataStore({ assetsDir, runtimeDir });
  try {
    const core = groundQuery("Mageblood", { store }).referenceEntries;
    const invalid = [
      { ...pack, entries: [entry, entry] },
      { ...pack, entries: [{ ...entry, sourcePatch: "2.0.0" }] },
      { ...pack, entries: [{ ...entry, sourceUrl: "https://invalid.example/path" }] },
      { ...pack, patch: "2.0.0", entries: [{ ...entry, sourcePatch: "2.0.0" }] },
      { ...pack, entries: [{ ...entry, coverage: "engine_data" }] },
      // reference must start with https://poe2db.tw/, not GitHub
      {
        ...pack,
        entries: [
          {
            ...entry,
            coverage: "reference",
            source: "poe2db_1_0",
            sourceUrl: `https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/blob/${pack.engineRef}/src/Data/Skills/act_str.lua`,
          },
        ],
      },
      // engine_data must start with exact GitHub blob/<engineRef>/src/Data/ prefix
      {
        ...pack,
        entries: [
          {
            ...entry,
            coverage: "engine_data",
            source: "pob2_skills_1_0",
            sourceUrl: `https://poe2db.tw/us/${pack.engineRef}`,
          },
        ],
      },
      // engine_data with mismatched engineRef commit SHA is rejected
      {
        ...pack,
        entries: [
          {
            ...entry,
            coverage: "engine_data",
            source: "pob2_skills_1_0",
            sourceUrl: `https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/blob/${"b".repeat(40)}/src/Data/Skills/act_str.lua`,
          },
        ],
      },
      // identity must reject extraneous sourceUrl
      {
        ...pack,
        entries: [
          {
            ...entry,
            coverage: "identity",
            source: "pob2_catalog_1_0",
            sourceUrl: "https://poe2db.tw/tw/Kalguuran_Standard",
          },
        ],
      },
      // empty aliases array rejected
      { ...pack, entries: [{ ...entry, aliases: [] }] },
    ];
    for (const bad of invalid) {
      fs.writeFileSync(file, gzipSync(JSON.stringify(bad)));
      assert.equal(groundQuery("卡爾葛之律", { store }).referenceCount, 0);
      assert.deepEqual(groundQuery("Mageblood", { store }).referenceEntries, core);
    }
    fs.writeFileSync(file, Buffer.alloc(2 * 1024 * 1024 + 1));
    assert.equal(groundQuery("卡爾葛之律", { store }).referenceCount, 0);
    fs.writeFileSync(file, Buffer.from("invalid gzip"));
    assert.equal(groundQuery("卡爾葛之律", { store }).referenceCount, 0);
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});

it("merges exact and folded pack matches before category filtering so exact hits of another kind never shadow folded hits", () => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-fold-cat-"));
  const file = path.join(runtimeDir, "ground-reference-pack.json.gz");
  const store = getGameDataStore({ assetsDir, runtimeDir });
  try {
    const skillEntry = {
      kind: "skill",
      slug: "pack_fold_skill",
      name: "Fold Collision Skill",
      nameZh: "測試重名詞條",
      entityId: "FoldCollisionSkillPlayer",
      summary: "Catalog identity only.",
      coverage: "identity",
      source: "pob2_catalog_1_0",
      sourcePatch: "1.0.0",
    };
    const uniqueEntry = {
      kind: "unique",
      slug: "pack_fold_unique",
      name: "Fold Collision Unique",
      nameZh: "测试重名词条",
      entityId: "unique:fold collision unique",
      summary: "Catalog identity only.",
      coverage: "identity",
      source: "pob2_catalog_1_0",
      sourcePatch: "1.0.0",
    };
    fs.writeFileSync(
      file,
      gzipSync(
        JSON.stringify({
          schemaVersion: 1,
          patch: "1.0.0",
          engineRef: "a".repeat(40),
          entries: [skillEntry, uniqueEntry],
        }),
      ),
    );
    const allHits = groundQuery("測試重名詞條", { store, referenceLimit: 5 });
    assert.deepEqual(
      allHits.referenceEntries.map((item) => item.slug),
      ["pack_fold_skill", "pack_fold_unique"],
    );
    const uniqueOnly = groundQuery("測試重名詞條", {
      store,
      category: "unique",
      referenceLimit: 5,
    });
    assert.deepEqual(
      uniqueOnly.referenceEntries.map((item) => item.slug),
      ["pack_fold_unique"],
    );
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});

it("preserves zh-rTW fallback cards and warnings when a pack entry matches the same query, and resolves EN-only pack entries via zh-rTW", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-zhtw-pack-"));
  const runtimeDir = path.join(root, "runtime");
  const engineDir = path.join(root, "engine");
  const twDir = path.join(engineDir, "Data", "poe2", "zh-rTW");
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(twDir, { recursive: true });
  fs.writeFileSync(
    path.join(twDir, "items.json"),
    JSON.stringify({
      entries: {
        "Endurance Charge": "測試耐力球",
        "Kalguuran Standard": "卡爾葛旗幟",
      },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(runtimeDir, "ground-reference-pack.json.gz"),
    gzipSync(
      JSON.stringify({
        schemaVersion: 1,
        patch: "1.0.0",
        engineRef: "a".repeat(40),
        entries: [
          {
            kind: "skill",
            slug: "pack_overlap_endurance",
            name: "Endurance Test Skill",
            nameZh: "測試耐力球",
            entityId: "EnduranceTestSkillPlayer",
            summary: "Catalog identity only.",
            coverage: "identity",
            source: "pob2_catalog_1_0",
            sourcePatch: "1.0.0",
          },
          {
            kind: "skill",
            slug: "pack_en_only_banner",
            name: "Kalguuran Standard",
            entityId: "CulturalBannerKalguurPlayer",
            summary: "Reference example; no simulation claim.",
            coverage: "reference",
            source: "poe2db_1_0",
            sourcePatch: "1.0.0",
            sourceUrl: "https://poe2db.tw/us/Kalguuran_Standard",
          },
        ],
      }),
    ),
  );
  const store = getGameDataStore({ assetsDir, runtimeDir, engineDir });
  try {
    const expectedEn = groundQuery("Endurance Charge", { store });
    assert.ok(expectedEn.count > 0 && expectedEn.warnings.length > 0);

    // Optional pack hit on the zh-TW query MUST NOT suppress zh-rTW fallback cards/warnings.
    const overlapped = groundQuery("測試耐力球", { store });
    assert.ok(overlapped.count > 0, "Expected zh-rTW fallback fact cards to be preserved");
    assert.ok(
      overlapped.warnings.some((w) => expectedEn.warnings.some((ew) => ew.ruleId === w.ruleId)),
      "Expected zh-rTW fallback guardrail warnings to be preserved",
    );
    assert.ok(
      overlapped.referenceEntries.some((item) => item.slug === "pack_overlap_endurance"),
      "Expected optional pack reference entry to still merge",
    );

    // EN-only pack entry resolves through the local zh-rTW dictionary too.
    const viaDict = groundQuery("卡爾葛旗幟", { store });
    assert.equal(viaDict.referenceEntries[0]?.slug, "pack_en_only_banner");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
