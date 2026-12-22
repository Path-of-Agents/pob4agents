// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { computeCnLexiconCoverage } from "../src/knowledge/cn_lexicon_coverage.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DATA_DIR = path.resolve(HERE, "../../../../assets/data");

function readJson(relPath: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(ASSETS_DATA_DIR, relPath), "utf8"));
}

function readGzJson(relPath: string): unknown {
  return JSON.parse(
    zlib.gunzipSync(fs.readFileSync(path.join(ASSETS_DATA_DIR, relPath))).toString("utf8"),
  );
}

const CN_STATS = {
  result: [
    {
      id: "pseudo",
      label: "综合",
      entries: [
        { id: "pseudo.a", text: "+#% 物理伤害", type: "pseudo" },
        { id: "pseudo.b", text: "未收录的中文词条", type: "pseudo" },
      ],
    },
  ],
};

const CN_ITEMS = {
  result: [
    {
      id: "map",
      label: "地图",
      entries: [{ type: "未收录的基底" }, { type: "引路石（ 1 阶）" }],
    },
  ],
};

describe("CN lexicon coverage report", () => {
  it("measures the shipped CN tables against the official CN snapshot", () => {
    const report = computeCnLexiconCoverage({
      cnStats: readJson("trade2_meta/cn_stats.json"),
      cnItems: readJson("trade2_meta/cn_items.json"),
      cnStatPatch: readGzJson("wegame_cn_stat_patch.json.gz"),
      craftL10n: readGzJson("poe2_craft_l10n.json.gz"),
      enBases: readGzJson("poe2_en_bases.json.gz"),
    });
    assert.equal(report.game, "poe2");
    assert.ok(report.dimensions.length >= 2, "expected the stat and item dimensions");
    for (const entry of report.dimensions) {
      assert.ok(entry.official > 0, `dimension ${entry.id} must measure a non-empty list`);
      assert.equal(entry.measurable, true);
      assert.ok(entry.ratio !== null);
      assert.ok((entry.ratio ?? 0) >= 0 && (entry.ratio ?? 0) <= 1);
      assert.equal(entry.missing, entry.official - entry.covered);
      assert.equal(entry.missingSample.length, Math.min(20, entry.missing));
    }
    assert.ok(report.weakestRatio !== null);
    assert.ok(report.weakest !== null);
  });

  it("counts an official stat text the patch cannot translate as missing", () => {
    const report = computeCnLexiconCoverage({
      cnStats: CN_STATS,
      cnItems: CN_ITEMS,
      cnStatPatch: { templates: { "+#% 物理伤害": "+#% increased Physical Damage" } },
      craftL10n: { zh_to_base: { "引路石（ 1 阶）": "Waystone" } },
      enBases: { Waystone: "waystone" },
    });
    const stats = report.dimensions.find((entry) => entry.id === "stat-texts");
    assert.ok(stats !== undefined);
    assert.equal(stats.official, 2);
    assert.equal(stats.covered, 1);
    assert.equal(stats.missing, 1);
    assert.deepEqual(stats.missingSample, ["未收录的中文词条"]);
  });

  it("counts an official item name without a shipped base name as missing", () => {
    const report = computeCnLexiconCoverage({
      cnStats: CN_STATS,
      cnItems: CN_ITEMS,
      cnStatPatch: { templates: { "+#% 物理伤害": "+#% increased Physical Damage" } },
      craftL10n: { zh_to_base: { "引路石（ 1 阶）": "Waystone" } },
      enBases: { Waystone: "waystone" },
    });
    const items = report.dimensions.find((entry) => entry.id === "item-names");
    assert.ok(items !== undefined);
    assert.equal(items.official, 2);
    assert.equal(items.covered, 1);
    assert.equal(items.missing, 1);
    assert.deepEqual(items.missingSample, ["未收录的基底"]);
  });

  it("reports an unmeasurable dimension as null, never as a healthy ratio", () => {
    const cases = [
      { name: "cn_stats missing", cnStats: { result: [] }, cnItems: CN_ITEMS },
      { name: "cn_items missing", cnStats: CN_STATS, cnItems: { result: [] } },
      { name: "both missing", cnStats: { result: [] }, cnItems: { result: [] } },
    ];
    for (const testCase of cases) {
      const report = computeCnLexiconCoverage({
        cnStats: testCase.cnStats,
        cnItems: testCase.cnItems,
        cnStatPatch: { templates: { "+#% 物理伤害": "+#% increased Physical Damage" } },
        craftL10n: { zh_to_base: { "引路石（ 1 阶）": "Waystone" } },
        enBases: { Waystone: "waystone" },
      });
      for (const entry of report.dimensions) {
        const measurable = entry.official > 0;
        assert.equal(entry.measurable, measurable, testCase.name);
        if (!measurable) {
          assert.equal(entry.ratio, null, `${testCase.name}: ${entry.id} must not report a ratio`);
        } else {
          assert.notEqual(entry.ratio, null, `${testCase.name}: ${entry.id} must report a ratio`);
        }
      }
      const unmeasurable = report.dimensions.filter((entry) => !entry.measurable);
      assert.equal(
        report.warnings.length,
        unmeasurable.length,
        `${testCase.name}: every unmeasurable dimension warns`,
      );
      if (unmeasurable.length === report.dimensions.length) {
        assert.equal(report.weakest, null, testCase.name);
        assert.equal(report.weakestRatio, null, testCase.name);
      } else {
        assert.ok(report.weakest !== null, testCase.name);
        assert.equal(report.weakest.measurable, true, testCase.name);
        assert.ok(report.weakestRatio !== null, testCase.name);
        const measured = report.dimensions.filter((entry) => entry.measurable);
        const lowest = Math.min(...measured.map((entry) => entry.ratio ?? 0));
        assert.equal(
          report.weakestRatio,
          lowest,
          `${testCase.name}: weakest is the lowest measurable`,
        );
      }
    }
  });

  it("reports a genuine 100% coverage as a ratio of 1", () => {
    const report = computeCnLexiconCoverage({
      cnStats: {
        result: [
          {
            id: "pseudo",
            label: "综合",
            entries: [{ id: "pseudo.a", text: "+#% 物理伤害", type: "pseudo" }],
          },
        ],
      },
      cnItems: { result: [{ id: "map", label: "地图", entries: [{ type: "引路石（ 1 阶）" }] }] },
      cnStatPatch: { templates: { "+#% 物理伤害": "+#% increased Physical Damage" } },
      craftL10n: { zh_to_base: { "引路石（ 1 阶）": "Waystone" } },
      enBases: { Waystone: "waystone" },
    });
    for (const entry of report.dimensions) {
      assert.equal(entry.measurable, true);
      assert.equal(entry.ratio, 1, `${entry.id} is fully covered`);
      assert.equal(entry.missing, 0);
    }
    assert.equal(report.weakestRatio, 1);
    assert.ok(report.weakest !== null);
  });
});
