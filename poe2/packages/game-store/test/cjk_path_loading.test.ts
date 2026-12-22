// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import {
  GameDataStore,
  groundQuery,
  loadAffinityCatalogFromDir,
  queryGameData,
} from "../src/index.js";

const BUNDLED_ASSETS_DATA_FILES = [
  "mechanics_facts.json",
  "mechanics_cookbook.json.gz",
  "poe2db_reference.json.gz",
  "poe2_en_bases.json.gz",
  "poe2_craft_l10n.json.gz",
  "rune_instill_catalog.json.gz",
  "wegame_cn_stat_patch.json.gz",
  "wegame_runes_gems.json.gz",
  "modsview_weights.json.gz",
  "affinity_catalog.json.gz",
  "tree_1_0.lua.gz",
] as const;

describe("Windows-safe CJK directory path loading and UTF-8 I/O", () => {
  it("loads SSOT assets, runs offline queries, and round-trips UTF-8 files under a Chinese directory path", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-中文路径测试-"));
    try {
      const cjkAssetsRoot = path.join(tmpRoot, "流放之路2资源", "离线数据");
      const cjkDataDir = path.join(cjkAssetsRoot, "data");
      const cjkRuntimeDir = path.join(tmpRoot, "运行时缓存", "存档目录");
      fs.mkdirSync(cjkDataDir, { recursive: true });
      fs.mkdirSync(cjkRuntimeDir, { recursive: true });

      const sourceDataDir = locatePoe2Assets().dataDir;
      for (const fileName of BUNDLED_ASSETS_DATA_FILES) {
        fs.copyFileSync(path.join(sourceDataDir, fileName), path.join(cjkDataDir, fileName));
      }

      // 1. UTF-8 JSON write + read round-trip inside CJK runtime directory
      const roundTripFile = path.join(cjkRuntimeDir, "苍白王谕-缓存校验.json");
      const payload = {
        alias: "苍白王谕",
        traditional: "蒼白君主的號令",
        notable: "天界合剂",
        affinity: "高阶雷鸣亲和",
      };
      fs.writeFileSync(roundTripFile, JSON.stringify(payload), "utf8");
      const readBack: unknown = JSON.parse(fs.readFileSync(roundTripFile, "utf8"));
      assert.deepEqual(readBack, payload);

      // 2. GameDataStore + affinity catalog + offline queries from CJK data directory
      const store = new GameDataStore({ dataDir: cjkDataDir, runtimeDir: cjkRuntimeDir });
      const affinityIdx = loadAffinityCatalogFromDir(cjkDataDir);
      assert.equal(affinityIdx.catalog.entries.length, 97);

      const translatePale = queryGameData("translate", "苍白王谕", { store, realm: "intl" });
      assert.ok(
        translatePale.items.some((i) => i.en === "Pale Sovereign's Demand"),
        "expected Pale Sovereign's Demand translation from CJK dataDir",
      );

      const treeById = queryGameData("tree", "49363", { store, preferBundledTree: true });
      assert.equal(treeById.count, 1);
      assert.equal(treeById.items[0]?.name, "Wildsurge Incantation");

      const stormCaster = queryGameData("gem", "Storm Caster", { store });
      assert.equal(stormCaster.count, 2);
      assert.deepEqual(
        stormCaster.items.map((i) => i.variantLabel),
        ["Cold", "Lightning"],
      );

      const grounded = groundQuery("高阶雷鸣亲和", { store });
      assert.ok(grounded.referenceEntries.some((e) => e.slug === "aff_greater_fulmination"));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
