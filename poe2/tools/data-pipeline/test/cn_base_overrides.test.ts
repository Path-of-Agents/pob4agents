// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { applyCnTrade2L10nRefresh } from "../src/assets/cn_refresh.js";
import { compileSsotArtifacts } from "../src/assets/emit_ssot.js";
import {
  VERIFIED_CN_TW_BASE_OVERRIDES,
  verifyCnBaseOverridesInSsot,
} from "../src/common/cn_base_overrides.js";
import { buildHanScriptSets, hasStrictTraditionalHan } from "../src/common/han_script.js";
import { loadHanFoldMap } from "../src/common/pobtools_zh.js";
import { CraftL10nDocSchema, WegameCnStatPatchDocSchema } from "../src/common/schemas.js";
import { applyPoe2dbOverlayToCraftAndPatch } from "../src/poe2db/ssot_l10n_overlay.js";
import {
  alignTrade2ItemsCnNames,
  alignTrade2StaticCnNames,
} from "../src/trade2/cn_items_alignment.js";
import { buildTrade2CnStatPatch } from "../src/trade2/cn_stat_patch.js";

const DATA_DIR = path.resolve(import.meta.dirname, "..", "..", "..", "..", "assets", "data");

describe("verified CN/TW item base overrides across SSOT pipelines", () => {
  it("keeps every verified CN base free of strict-Traditional Han chars and present in shipped SSOT assets", () => {
    const scriptSets = buildHanScriptSets(loadHanFoldMap(DATA_DIR));
    assert.ok(VERIFIED_CN_TW_BASE_OVERRIDES.length >= 10);

    const seenEn = new Set<string>();
    const seenZh = new Set<string>();
    for (const entry of VERIFIED_CN_TW_BASE_OVERRIDES) {
      assert.equal(seenEn.has(entry.canonicalEn), false, `duplicate EN: ${entry.canonicalEn}`);
      seenEn.add(entry.canonicalEn);
      assert.notEqual(entry.cn, entry.tw, `CN and TW must differ for ${entry.canonicalEn}`);
      assert.equal(
        hasStrictTraditionalHan(entry.cn, scriptSets),
        false,
        `strict-Traditional char leaked in CN '${entry.cn}' for ${entry.canonicalEn}`,
      );
      assert.equal(seenZh.has(entry.cn), false, `duplicate CN key: ${entry.cn}`);
      assert.equal(seenZh.has(entry.tw), false, `duplicate TW key: ${entry.tw}`);
      seenZh.add(entry.cn);
      seenZh.add(entry.tw);
    }

    const res = verifyCnBaseOverridesInSsot(DATA_DIR);
    assert.equal(res.ok, true, `SSOT violations: ${res.violations.join("; ")}`);
    assert.equal(res.checkedCount, VERIFIED_CN_TW_BASE_OVERRIDES.length);
  });

  it("reports ok=false with explicit violations when 精工箭袋 or base_en_to_cn is missing from SSOT", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cn-base-neg-"));
    try {
      const writeGz = (name: string, obj: unknown): void => {
        fs.writeFileSync(path.join(tmpDir, name), zlib.gzipSync(Buffer.from(JSON.stringify(obj))));
      };
      writeGz("poe2_en_bases.json.gz", { "Primed Quiver": "Quivers" });
      writeGz("poe2_craft_l10n.json.gz", {
        version: "1.0.0",
        source: "test",
        base_to_slug: { "Primed Quiver": "Quivers" },
        zh_to_base: { 灌注箭袋: "Primed Quiver" },
        zh_stat_templates: {},
      });
      writeGz("wegame_cn_stat_patch.json.gz", {
        schema_version: 1,
        patch: "1.0.0",
        source: "test",
        max_placeholders: 1,
        stat_count: 0,
        multiline_count: 0,
        rejected_multi_hash_count: 0,
        templates: {},
        zh_to_unique: {},
      });

      const bothMissing = verifyCnBaseOverridesInSsot(tmpDir);
      assert.equal(bothMissing.ok, false);
      assert.equal(bothMissing.checkedCount, 1);
      assert.ok(
        bothMissing.violations.some((v) => v.includes("zh_to_base['精工箭袋']")),
        `expected zh_to_base['精工箭袋'] violation, got ${JSON.stringify(bothMissing.violations)}`,
      );
      assert.ok(
        bothMissing.violations.some((v) => v.includes("base_en_to_cn['Primed Quiver']")),
        `expected base_en_to_cn['Primed Quiver'] violation, got ${JSON.stringify(bothMissing.violations)}`,
      );

      // Present in zh_to_base but still missing from base_en_to_cn -> must still fail closed
      writeGz("poe2_craft_l10n.json.gz", {
        version: "1.0.0",
        source: "test",
        base_to_slug: { "Primed Quiver": "Quivers" },
        zh_to_base: { 灌注箭袋: "Primed Quiver", 精工箭袋: "Primed Quiver" },
        zh_stat_templates: {},
      });
      const patchMissing = verifyCnBaseOverridesInSsot(tmpDir);
      assert.equal(patchMissing.ok, false);
      assert.equal(patchMissing.violations.length, 1);
      assert.ok(patchMissing.violations[0]?.includes("base_en_to_cn['Primed Quiver']"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("preserves both 精工箭袋 and 灌注箭袋 during compileSsotArtifacts even when zhPack only provides TW", () => {
    const intlItems = {
      result: [
        {
          id: "armour",
          label: "Armour",
          entries: [{ type: "Primed Quiver" }, { type: "Volant Quiver" }],
        },
      ],
    };
    const cnItems = {
      result: [
        {
          id: "armour",
          label: "护甲",
          entries: [{ type: "精工箭袋" }, { type: "飞矢箭袋" }],
        },
      ],
    };
    const staticCn = alignTrade2StaticCnNames({ result: [] }, { result: [] });
    const itemsCn = alignTrade2ItemsCnNames(intlItems, cnItems, {
      knownCnBases: { "Primed Quiver": ["灌注箭袋"], "Volant Quiver": ["速射箭袋"] },
    });
    assert.equal(itemsCn.baseEnToCn.get("Primed Quiver"), "精工箭袋");
    assert.equal(itemsCn.baseEnToCn.get("Volant Quiver"), "飞矢箭袋");

    const statPatch = buildTrade2CnStatPatch({ result: [] }, { result: [] });
    const artifacts = compileSsotArtifacts({
      patch: "1.0.1",
      generatedAt: "2026-01-01T00:00:00Z",
      bases: [
        { name: "Primed Quiver", baseSlug: "Quivers", type: "Quiver", tags: ["quiver"] },
        { name: "Volant Quiver", baseSlug: "Quivers", type: "Quiver", tags: ["quiver"] },
      ],
      runes: [],
      gems: [],
      emotions: [],
      excludedJewelEmotions: [],
      spiritSupports: [],
      misc: null,
      tree: null,
      questRewards: [],
      spectres: [],
      zhPack: {
        cnItems: {},
        twItems: { "Primed Quiver": "灌注箭袋", "Volant Quiver": "速射箭袋" },
        cnGems: {},
        twGems: {},
        cnPassives: {},
        twPassives: {},
        cnStats: {},
        twStats: {},
        twStatsById: {},
      },
      trade2CnOverlay: {
        staticCn,
        itemsCn,
        nonGemIntlBases: new Set(["Primed Quiver", "Volant Quiver"]),
        statPatch,
      },
    });

    assert.equal(artifacts.craftL10n.zh_to_base.精工箭袋, "Primed Quiver");
    assert.equal(artifacts.craftL10n.zh_to_base.灌注箭袋, "Primed Quiver");
    assert.equal(artifacts.craftL10n.zh_to_base.飞矢箭袋, "Volant Quiver");
    assert.equal(artifacts.craftL10n.zh_to_base.速射箭袋, "Volant Quiver");
    assert.equal(artifacts.wegameCnStatPatch?.base_en_to_cn?.["Primed Quiver"], "精工箭袋");
    assert.equal(artifacts.wegameCnStatPatch?.base_en_to_cn?.["Volant Quiver"], "飞矢箭袋");
  });

  it("preserves both CN and TW quiver aliases through applyCnTrade2L10nRefresh and applyPoe2dbOverlayToCraftAndPatch", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cn-base-overrides-"));
    try {
      const assetsDir = path.join(tmpRoot, "assets");
      const dataDir = path.join(assetsDir, "data");
      fs.mkdirSync(dataDir, { recursive: true });
      const writeGz = (name: string, obj: unknown): void => {
        fs.writeFileSync(path.join(dataDir, name), zlib.gzipSync(Buffer.from(JSON.stringify(obj))));
      };
      writeGz("poe2_craft_l10n.json.gz", {
        version: "1.0.0",
        source: "test",
        base_to_slug: { "Primed Quiver": "Quivers", "Volant Quiver": "Quivers" },
        zh_to_base: { 灌注箭袋: "Primed Quiver", 速射箭袋: "Volant Quiver" },
        zh_stat_templates: {},
      });
      writeGz("rune_instill_catalog.json.gz", {
        version: "1.0.0",
        source: "test",
        runes: [],
        emotions: [],
        excluded_jewel_emotions: [],
        instills: [],
        gold_respec_prices: [],
        spirit_supports: [],
      });
      writeGz("wegame_runes_gems.json.gz", {
        version: "1.0.0",
        source: "test",
        bases: ["Primed Quiver", "Volant Quiver"],
        runes: [],
        gems: [],
      });
      writeGz("wegame_cn_stat_patch.json.gz", {
        schema_version: 1,
        patch: "1.0.0",
        source: "test",
        max_placeholders: 1,
        stat_count: 0,
        multiline_count: 0,
        rejected_multi_hash_count: 0,
        templates: {},
        zh_to_unique: {},
      });
      fs.writeFileSync(
        path.join(assetsDir, "manifest.json"),
        JSON.stringify({
          schemaVersion: 1,
          game: "poe2",
          counts: { lua: 0, data: 0, total: 0 },
          files: [],
        }),
        "utf8",
      );

      applyCnTrade2L10nRefresh({
        assetsDataDir: dataDir,
        patch: "1.0.1",
        write: true,
        docs: {
          intlLeagues: { result: [{ id: "Standard", realm: "poe2" }] },
          cnLeagues: { result: [{ id: "永久", realm: "poe2" }] },
          intlStatic: { result: [] },
          cnStatic: { result: [] },
          intlItems: {
            result: [
              {
                id: "armour",
                label: "Armour",
                entries: [{ type: "Primed Quiver" }, { type: "Volant Quiver" }],
              },
            ],
          },
          cnItems: {
            result: [
              {
                id: "armour",
                label: "护甲",
                entries: [{ type: "精工箭袋" }, { type: "飞矢箭袋" }],
              },
            ],
          },
          intlStats: { result: [] },
          cnStats: { result: [] },
        },
      });

      const refreshedCraft = CraftL10nDocSchema.parse(
        JSON.parse(
          zlib
            .gunzipSync(fs.readFileSync(path.join(dataDir, "poe2_craft_l10n.json.gz")))
            .toString("utf8"),
        ),
      );
      const refreshedPatch = WegameCnStatPatchDocSchema.parse(
        JSON.parse(
          zlib
            .gunzipSync(fs.readFileSync(path.join(dataDir, "wegame_cn_stat_patch.json.gz")))
            .toString("utf8"),
        ),
      );
      assert.equal(refreshedCraft.zh_to_base.精工箭袋, "Primed Quiver");
      assert.equal(refreshedCraft.zh_to_base.灌注箭袋, "Primed Quiver");
      assert.equal(refreshedCraft.zh_to_base.飞矢箭袋, "Volant Quiver");
      assert.equal(refreshedCraft.zh_to_base.速射箭袋, "Volant Quiver");
      assert.equal(refreshedPatch.base_en_to_cn?.["Primed Quiver"], "精工箭袋");
      assert.equal(refreshedPatch.base_en_to_cn?.["Volant Quiver"], "飞矢箭袋");

      // PoE2DB overlay also reconciles TW-only bases lacking strict-Traditional Han chars dynamically
      const hanFoldMap = loadHanFoldMap(DATA_DIR);
      const overlayRes = applyPoe2dbOverlayToCraftAndPatch({
        enBases: { "Primed Quiver": "Quivers", "Synthetic Quiver": "Quivers" },
        craft: CraftL10nDocSchema.parse({
          version: "1.0.0",
          source: "test",
          base_to_slug: { "Primed Quiver": "Quivers", "Synthetic Quiver": "Quivers" },
          zh_to_base: { 灌注箭袋: "Primed Quiver", 合成箭袋: "Synthetic Quiver" },
          zh_stat_templates: {},
        }),
        patch: WegameCnStatPatchDocSchema.parse({
          schema_version: 1,
          source: "test",
          patch: "1.0.0",
          max_placeholders: 1,
          stat_count: 0,
          multiline_count: 0,
          rejected_multi_hash_count: 0,
          templates: {},
          zh_to_unique: {},
        }),
        baseCnBySlugKey: new Map([["synthetic_quiver", "测试箭袋"]]),
        uniqueCnBySlugKey: new Map(),
        hanFoldMap,
        absDataDir: DATA_DIR,
      });
      assert.equal(overlayRes.craft.zh_to_base.精工箭袋, "Primed Quiver");
      assert.equal(overlayRes.craft.zh_to_base.灌注箭袋, "Primed Quiver");
      assert.equal(overlayRes.craft.zh_to_base.测试箭袋, "Synthetic Quiver");
      assert.equal(overlayRes.craft.zh_to_base.合成箭袋, "Synthetic Quiver");
      assert.equal(overlayRes.patch.base_en_to_cn?.["Primed Quiver"], "精工箭袋");
      assert.equal(overlayRes.patch.base_en_to_cn?.["Synthetic Quiver"], "测试箭袋");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
