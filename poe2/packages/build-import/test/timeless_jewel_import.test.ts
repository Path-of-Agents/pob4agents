// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { POE2_ABYSSAL_NOTABLES_I18N } from "@pob4agents/game-data";
import {
  createEmptyD2CoreEngineTables,
  loadD2CoreEngineTables,
  parseTreeNodeLookupsLua,
} from "../src/build_import/d2core/engine_tables.js";
import { renderD2CoreItem } from "../src/build_import/d2core/items.js";
import {
  describeD2CoreStats,
  parseStatDescriptionsLua,
} from "../src/build_import/d2core/stat_describer.js";
import { renderWeGameItemText } from "../src/build_import/wegame/item_render.js";
import { parseWeGameTreeSection } from "../src/build_import/wegame/quest_passives.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";

describe("PoE2 Timeless Jewel WeGame and d2core import fidelity", () => {
  it("translates CN 被抑制, TW 被征服, and AbyssJewelHistoricOverrideNotable rich links for all 25 notables while preserving {desecrated}", () => {
    const tr = new WeGameTranslator();

    for (const ab of POE2_ABYSSAL_NOTABLES_I18N) {
      const cnPlain = tr.translateStatLine(`{desecrated}一个被抑制的核心天赋技能变为 ${ab.cn}`);
      assert.deepEqual(cnPlain, {
        translated: `{desecrated}One Conquered Notable Passive Skill becomes ${ab.en}`,
        matched: true,
      });

      const cnRich = tr.translateStatLine(
        `{desecrated}一个被抑制的核心天赋技能变为 [${ab.id}|${ab.cn}]`,
      );
      assert.deepEqual(cnRich, {
        translated: `{desecrated}One Conquered Notable Passive Skill becomes ${ab.en}`,
        matched: true,
      });

      const twOfficial = tr.translateStatLine(`{desecrated}一個被征服的核心天賦成為 ${ab.tw}`);
      assert.deepEqual(twOfficial, {
        translated: `{desecrated}One Conquered Notable Passive Skill becomes ${ab.en}`,
        matched: true,
      });

      const twVariantRich = tr.translateStatLine(
        `{desecrated}1 個被征服的核心天賦技能變為 [${ab.id}|${ab.tw}]`,
      );
      assert.deepEqual(twVariantRich, {
        translated: `{desecrated}One Conquered Notable Passive Skill becomes ${ab.en}`,
        matched: true,
      });
    }

    // Hybrid English sentence with Chinese rich link also resolves cleanly.
    const hybrid = tr.translateStatLine(
      "{desecrated}One Conquered Notable Passive Skill becomes [AbyssJewelHistoricOverrideNotable_T_T_21|守魂者]",
    );
    assert.deepEqual(hybrid, {
      translated: "{desecrated}One Conquered Notable Passive Skill becomes Spiritkeeper",
      matched: true,
    });
  });

  it("disambiguates conquered +all Attributes skill_overrides without misclassifying non-Str nodes into strNodes", () => {
    const tr = new WeGameTranslator();
    const warnings = new Set<string>();
    const parsed = parseWeGameTreeSection(
      {
        hashes: [101, 102, 103, 104, 105, 106, 107],
        specialisations: {},
        skill_overrides: {
          // Normal single-attribute nodes still map directly.
          "101": { grantedStrength: 5, name: "力量" },
          "102": { grantedDexterity: 5 },
          // Conquered Intelligence node with "+3 to all Attributes" (3/3/8) -> int, not str.
          "103": {
            name: "智慧",
            grantedStrength: 3,
            grantedDexterity: 3,
            grantedIntelligence: 8,
          },
          // Conquered Dexterity node with "+3 to all Attributes" without name (3/8/3) -> strict max dex.
          "104": {
            grantedStrength: 3,
            grantedDexterity: 8,
            grantedIntelligence: 3,
          },
          // Conquered Intelligence node with "+8 to Strength" bonus (8/0/5) -> name "智慧" wins.
          "105": {
            name: "智慧",
            grantedStrength: 8,
            grantedDexterity: 0,
            grantedIntelligence: 5,
          },
          // Equal all-attributes node without discriminating name/stat (3/3/3) -> never dumped into strNodes.
          "106": {
            grantedStrength: 3,
            grantedDexterity: 3,
            grantedIntelligence: 3,
          },
          // Conquered node with zero attributes -> safe no-op.
          "107": {
            name: "贡品",
            grantedStrength: 0,
            grantedDexterity: 0,
            grantedIntelligence: 0,
          },
        },
        quest_stats: [],
      },
      tr,
      warnings,
    );

    assert.deepEqual(parsed.attrNodes.str, [101]);
    assert.deepEqual(parsed.attrNodes.dex, [102, 104]);
    assert.deepEqual(parsed.attrNodes.int, [103, 105]);
  });

  it("emits Historic footer for Timeless Jewels in WeGame item_render without duplicating an existing Historic line", () => {
    const tr = new WeGameTranslator({
      zhToUnique: { 永生之恨: "Undying Hate", 英雄的悲歌: "Heroic Tragedy" },
    });
    const warnings = new Set<string>();

    const undyingText = renderWeGameItemText(
      {
        frameType: 3,
        name: "永生之恨",
        baseType: "Timeless Jewel",
        jewelRadiusLabel: "Very Large",
        explicitMods: [
          "Passives in radius are Conquered by the Abyssals",
          "{desecrated}一个被抑制的核心天赋技能变为 [AbyssJewelHistoricOverrideNotable_T_T_21|守魂者]",
        ],
        corrupted: true,
      },
      tr,
      warnings,
      false,
    );
    assert.ok(
      undyingText.includes("{desecrated}One Conquered Notable Passive Skill becomes Spiritkeeper"),
    );
    assert.ok(undyingText.endsWith("\nHistoric\nCorrupted"));

    const alreadyHistoric = renderWeGameItemText(
      {
        frameType: 3,
        name: "英雄的悲歌",
        baseType: "Timeless Jewel",
        jewelRadiusLabel: "Very Large",
        explicitMods: ["Historic"],
      },
      tr,
      warnings,
      false,
    );
    const historicMatches = alreadyHistoric.match(/^Historic$/gm) ?? [];
    assert.equal(historicMatches.length, 1);

    // CN/TW Timeless Jewel baseType fallback still emits Historic footer even without unique/base dict match.
    const emptyTr = new WeGameTranslator();
    for (const rawBase of ["永恒珠宝", "永恆珠寶"] as const) {
      const zhBaseText = renderWeGameItemText(
        {
          frameType: 3,
          name: "未知传奇",
          baseType: rawBase,
          jewelRadiusLabel: "Very Large",
          explicitMods: ["Passives in radius are Conquered by the Abyssals"],
        },
        emptyTr,
        warnings,
        false,
      );
      assert.ok(
        zhBaseText.endsWith("\nHistoric"),
        `expected Historic footer for raw baseType ${rawBase}`,
      );
    }
  });

  it("merges all 25 Abyssal historic override hashes into d2core nodeNameByHash and strips rich-link brackets", () => {
    // 1. parseTreeNodeLookupsLua preserves tree.lua keys while merging all 25 Abyssal overrides.
    const { nodeNameByHash, notableByStringId } = parseTreeNodeLookupsLua(`return {
  nodes={
    [53214]={ isNotable=true, name="Leadership", skill=53214, stringId="auras23" },
    [46501]={ isNotable=true, name="TreeOverrideWins", skill=46501, stringId="tree_override" },
  }
}`);
    assert.equal(nodeNameByHash.get(53214), "Leadership");
    assert.equal(nodeNameByHash.get(46501), "TreeOverrideWins");
    assert.equal(nodeNameByHash.get(32578), "Ephemeral Contact");
    assert.equal(nodeNameByHash.get(12628), "Twice Bled");
    assert.equal(notableByStringId.get("abyssjewelhistoricoverridenotable_t_t_21"), "Spiritkeeper");

    // 2. loadD2CoreEngineTables includes all 25 hashes even without engineDir.
    const defaultTables = loadD2CoreEngineTables();
    for (const ab of POE2_ABYSSAL_NOTABLES_I18N) {
      assert.equal(defaultTables.nodeNameByHash.get(ab.hash), ab.en);
    }

    // 3. stat_describer resolves hash 46501 to Spiritkeeper (not raw integer) and strips rich-link brackets.
    const statDescIndex = parseStatDescriptionsLua(`return {
\t[8311]={
\t\t[1]={
\t\t\t[1]={
\t\t\t\t[1]={ k="passive_hash", v=1 },
\t\t\t\tlimit={ [1]={ [1]="#", [2]="#" } },
\t\t\t\ttext="One Conquered Notable Passive Skill becomes {0}"
\t\t\t}
\t\t},
\t\tstats={ [1]="local_historic_jewel_override_1_conquored_notable_to_passive_hash_1" }
\t},
\t[8312]={
\t\t[1]={
\t\t\t[1]={
\t\t\t\tlimit={ [1]={ [1]="#", [2]="#" } },
\t\t\t\ttext="One Conquered Notable Passive Skill becomes [AbyssJewelHistoricOverrideNotable_T_T_21|Spiritkeeper]"
\t\t\t}
\t\t},
\t\tstats={ [1]="rich_link_test_stat" }
\t},
}`);

    const described = describeD2CoreStats(
      new Map([
        ["local_historic_jewel_override_1_conquored_notable_to_passive_hash_1", 46501],
        ["rich_link_test_stat", 1],
      ]),
      statDescIndex,
      { nodeNameByHash: defaultTables.nodeNameByHash },
    );
    assert.deepEqual(described, [
      "One Conquered Notable Passive Skill becomes Spiritkeeper",
      "One Conquered Notable Passive Skill becomes Spiritkeeper",
    ]);

    // 4. renderD2CoreItem strips rich links in both modTable fallback lines and sourceImport.unparsedMods.
    const tables = createEmptyD2CoreEngineTables({
      baseByMetadata: new Map([
        ["metadata/items/jewels/jeweltimeless", { name: "Timeless Jewel", type: "Jewel" }],
      ]),
      uniqueNameById: new Map([["FourUniqueJewelUndyingHate", "Undying Hate"]]),
      statDescIndex,
      nodeNameByHash: defaultTables.nodeNameByHash,
      modTextById: new Map([
        [
          "FallbackRichMod",
          ["Grants [AbyssJewelHistoricOverrideNotable_T_T_24|Kingslayer] effect"],
        ],
      ]),
    });
    const warnings = new Set<string>();
    const rendered = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelTimeless",
        unique: "FourUniqueJewelUndyingHate",
        rarity: "unique",
        mods: [
          {
            group: "desecrated",
            id: "HistoricNotable1",
            values: {
              local_historic_jewel_override_1_conquored_notable_to_passive_hash_1: 46501,
            },
          },
          {
            group: "explicit",
            id: "FallbackRichMod",
            values: { dummy: 1 },
          },
        ],
        sourceImport: {
          unparsedMods: [
            "{desecrated}One Conquered Notable Passive Skill becomes [AbyssJewelHistoricOverrideNotable_T_T_21|Spiritkeeper]",
          ],
        },
      },
      tables,
      warnings,
    );
    assert.ok(rendered !== null);
    assert.ok(
      rendered.text.includes(
        "{desecrated}One Conquered Notable Passive Skill becomes Spiritkeeper",
      ),
    );
    assert.ok(rendered.text.includes("Grants Kingslayer effect"));
    assert.equal(rendered.text.includes("["), false);
    assert.equal(rendered.text.includes("]"), false);
    assert.equal(rendered.text.includes("46501"), false);
  });
});
