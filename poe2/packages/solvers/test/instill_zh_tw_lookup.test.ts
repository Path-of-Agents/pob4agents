// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatOrderedRecipe,
  normalizeEmotionName,
  parseRuneInstillCatalog,
  priceInstillRecipe,
  searchInstills,
} from "../src/index.js";
import { lookupInstill } from "../src/rune/catalog.js";

const FIXTURE_RAW = {
  version: "1.0.0",
  runes: [],
  emotions: [
    {
      short: "Guilt",
      legacy_name: "Distilled Guilt",
      live_name: "Diluted Liquid Guilt",
      metadata_id: "Metadata/Items/Currency/DistilledEmotion2",
      tier_level: 1,
      zh_cn: "稀释的液化内疚",
      zh_tw: "稀釋的液態罪惡",
    },
    {
      short: "Envy",
      legacy_name: "Distilled Envy",
      live_name: "Liquid Envy",
      metadata_id: "Metadata/Items/Currency/DistilledEmotion5",
      tier_level: 5,
      zh_cn: "液化嫉妒",
      zh_tw: "液態忌妒",
    },
    {
      short: "Isolation",
      legacy_name: "Distilled Isolation",
      live_name: "Concentrated Liquid Isolation",
      metadata_id: "Metadata/Items/Currency/DistilledEmotion10",
      tier_level: 10,
      zh_cn: "浓缩的液化孤立",
      zh_tw: "濃縮液態孤立",
    },
  ],
  excluded_jewel_emotions: [],
  instills: [
    {
      node_id: 46365,
      name: "Gigantic Following",
      zh_cn: "庞大侍从",
      recipe: ["Envy", "Guilt", "Isolation"],
      stats: ["Your Minions are Gigantic"],
    },
    {
      node_id: 31826,
      name: "Long Distance Relationship",
      zh_cn: "长距离关系",
      zh_tw: "遠距關係",
      recipe: ["Guilt", "Envy", "Guilt"],
      stats: ["30% increased Presence Area of Effect"],
    },
  ],
  gold_respec_prices: [100],
  spirit_supports: [],
};

describe("solvers/rune zh-TW instill lookup and recipe formatting", () => {
  it("parses optional catalog zh_tw and matches Traditional Chinese queries directly and via foldHan", () => {
    const parsed = parseRuneInstillCatalog(FIXTURE_RAW);
    assert.equal(parsed.ok, true);
    const catalog = parsed.value;

    // Catalog-bundled zh_tw exact match
    const byTw = lookupInstill(catalog, "遠距關係");
    assert.ok(byTw !== null);
    assert.equal(byTw.nodeId, 31826);
    assert.equal(byTw.zhTw, "遠距關係");

    // Traditional Han variant of zh_cn matches via foldHan
    const byTradCn = lookupInstill(catalog, "龐大侍從");
    assert.ok(byTradCn !== null);
    assert.equal(byTradCn.nodeId, 46365);

    // Optional zhTw is omitted from PricedInstillRecipe when absent, included when present
    const pricedNoTw = priceInstillRecipe(byTradCn, catalog);
    assert.equal(pricedNoTw.ok, true);
    assert.equal("zhTw" in pricedNoTw.value, false);

    const pricedWithTw = priceInstillRecipe(byTw, catalog);
    assert.equal(pricedWithTw.ok, true);
    assert.equal(pricedWithTw.value.zhTw, "遠距關係");
  });

  it("matches runtime zh-rTW names supplied via extraTwByEn with exact matches prioritized", () => {
    const parsed = parseRuneInstillCatalog(FIXTURE_RAW);
    assert.equal(parsed.ok, true);
    const catalog = parsed.value;

    const runtimeTw = new Map<string, string>([["gigantic following", "巨大追隨者"]]);

    const exactHits = searchInstills(catalog, "巨大追隨者", 10, runtimeTw);
    assert.equal(exactHits.length, 1);
    assert.equal(exactHits[0]?.nodeId, 46365);

    const subHits = searchInstills(catalog, "追隨者", 10, runtimeTw);
    assert.equal(subHits.length, 1);
    assert.equal(subHits[0]?.nodeId, 46365);
  });

  it("formats ordered recipes in zh-TW using EmotionEntry.zhTw and normalizes Traditional emotion names", () => {
    const parsed = parseRuneInstillCatalog(FIXTURE_RAW);
    assert.equal(parsed.ok, true);
    const catalog = parsed.value;

    const formatted = formatOrderedRecipe(["Envy", "Guilt", "Isolation"], catalog, "zh-TW");
    assert.equal(formatted.ok, true);
    assert.ok(formatted.value.includes("液態忌妒 (Liquid Envy)"));
    assert.ok(formatted.value.includes("稀釋的液態罪惡 (Diluted Liquid Guilt)"));
    assert.ok(formatted.value.includes("濃縮液態孤立 (Concentrated Liquid Isolation)"));

    const norm = normalizeEmotionName("稀釋的液態罪惡", catalog);
    assert.equal(norm.ok, true);
    assert.equal(norm.value.short, "Guilt");
  });
  it("indexes folded Taiwan emotion aliases while preserving exact aliases", () => {
    const parsed = parseRuneInstillCatalog(FIXTURE_RAW);
    assert.equal(parsed.ok, true);
    const catalog = parsed.value;
    for (const [query, expected] of [
      ["稀釋的液態罪惡", "Guilt"],
      ["稀释的液态罪恶", "Guilt"],
      ["濃縮液態孤立", "Isolation"],
      ["浓缩液态孤立", "Isolation"],
    ] as const) {
      assert.equal(catalog.emotionsByKey.get(query)?.short, expected);
      const result = normalizeEmotionName(query, catalog);
      assert.equal(result.ok, true);
      assert.equal(result.value.short, expected);
    }
    const collision = parseRuneInstillCatalog({
      ...FIXTURE_RAW,
      emotions: [...FIXTURE_RAW.emotions, { short: "Exact", zh_tw: "稀释的液态罪恶" }],
    });
    assert.equal(collision.ok, true);
    assert.equal(collision.value.emotionsByKey.get("稀释的液态罪恶")?.short, "Exact");
    assert.equal(collision.value.emotionsByKey.get("稀釋的液態罪惡")?.short, "Guilt");
  });
});
