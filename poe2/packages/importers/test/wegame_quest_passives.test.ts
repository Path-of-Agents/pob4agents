// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import type { QuestRewardSpecInput } from "../src/build_import/wegame/quest_config.js";

const ALL_16_QUEST_HASHES = [
  7855, 9654, 14354, 17386, 22820, 30762, 34570, 46213, 48343, 49123, 49308, 52660, 55625, 61559,
  61963, 64768,
] as const;

const SEVEN_CHOICE_HASHES = [7855, 22820, 30762, 52660, 61559, 61963, 64768] as const;

const SAMPLE_QUEST_REWARDS: readonly QuestRewardSpecInput[] = [
  { configKey: "questAct 1ClearfellBeira", stat: "+10% to Cold Resistance" },
  { configKey: "questAct 1FreythornKing In The Mists", stat: "+30 to Spirit" },
  { configKey: "questAct 1Ogham ManorCandlemass", stat: "+20 to maximum Life" },
  {
    configKey: "questAct 2Valley of the TitansMedallion",
    options: [
      "30% increased Charm Charges Gained\n\t+1 Charm Slot",
      "30% increased Charm Effect Duration\n\t+1 Charm Slot",
    ],
  },
  {
    configKey: "questAct 2Spires of DesharSisters of Garukhan Shrine",
    stat: "+10% to Lightning Resistance",
  },
  { configKey: "questAct 3Azak BogIgnagduk", stat: "+30 to Spirit" },
  {
    configKey: "questAct 3Venom CryptsVenom Draught",
    options: [
      "25% increased Stun Threshold",
      "30% increased Elemental Ailment Threshold",
      "25% increased Mana Regeneration Rate",
    ],
  },
  { configKey: "questAct 3Jiquani's MachinariumBlackjaw", stat: "+10% to Fire Resistance" },
  { configKey: "questAct 4Eye of HinekoraSilent Hall", stat: "5% increased Maximum Mana" },
  {
    configKey: "questAct 4Eye of HinekoraTribal Medicine",
    options: [
      "30% increased Global Armour, Evasion and Energy Shield",
      "+15% of Armour also applies to Elemental Damage\n\tGain Deflection Rating equal to 12% of Evasion Rating\n\t12% faster start of Energy Shield Recharge",
    ],
  },
  {
    configKey: "questAct 4Halls Of The DeadTawhoa's Test",
    options: ["+5 to Dexterity", "+5% to Lightning Resistance"],
  },
  {
    configKey: "questAct 4Halls Of The DeadTasalio's Test",
    options: ["+5 to Intelligence", "+5% to Cold Resistance"],
  },
  {
    configKey: "questAct 4Halls Of The DeadNgamahu's Test",
    options: ["+5 to Strength", "+5% to Fire Resistance"],
  },
  {
    configKey: "questAct 4Abandoned PrisonGoddess of Justice",
    options: ["30% increased Life Recovery from Flasks", "30% increased Mana Recovery from Flasks"],
  },
  {
    configKey: "questInterlude 2Khari CrossingMolten Shrine",
    stat: "5% increased maximum Life",
  },
  { configKey: "questInterlude 3Kriar VillageLythara", stat: "+40 to Spirit" },
];

function buildSampleWeGameBundle(
  overrides: Readonly<Record<string, unknown>>,
  extraQuestStats: readonly string[] = [],
): Record<string, unknown> {
  return {
    format: "wegame",
    version: 1,
    role: { level: 93, class_name: "Master at Arms" },
    talent_tree: {
      hashes: [50042, 34463, 4527, ...ALL_16_QUEST_HASHES],
      specialisations: { set1: [13437], set2: [18262], set3: [3446] },
      skill_overrides: {
        "4527": { grantedStrength: 5, name: "力量" },
        "3446": { grantedDexterity: 5, name: "敏捷" },
        ...overrides,
      },
      quest_stats: ["59 [BrokenFace|Broken Boss Faces]", ...extraQuestStats],
    },
    equipments: [],
    skills: [],
  };
}

describe("WeGame 1.0 QuestFlagRewardPassive hashes conversion", () => {
  it("strips all 16 QuestFlagRewardPassive hashes from <Spec nodes>, enables all 9 fixed quest booleans, and warns on null choice overrides", () => {
    const nullChoiceOverrides: Record<string, null> = {};
    for (const h of SEVEN_CHOICE_HASHES) {
      nullChoiceOverrides[String(h)] = null;
    }

    const res = convertWeGameBundleToPob2Xml(buildSampleWeGameBundle(nullChoiceOverrides), {
      questRewards: SAMPLE_QUEST_REWARDS,
    });

    const specNodesMatch = /<Spec[^>]*\snodes="([^"]*)"/.exec(res.xml);
    assert.ok(specNodesMatch !== null, "Expected <Spec nodes=...> in XML");
    const specNodeIds = new Set(
      (specNodesMatch[1] ?? "")
        .split(",")
        .filter((s) => s.length > 0)
        .map((s) => Number.parseInt(s, 10)),
    );

    // Real tree & WS nodes stay; none of the 16 campaign quest hashes leak into <Spec nodes>.
    for (const expectedId of [50042, 34463, 4527, 13437, 18262, 3446]) {
      assert.ok(specNodeIds.has(expectedId), `Expected tree node ${expectedId} to remain`);
    }
    for (const questHash of ALL_16_QUEST_HASHES) {
      assert.equal(
        specNodeIds.has(questHash),
        false,
        `QuestFlagRewardPassive hash ${questHash} must not be emitted in <Spec nodes>`,
      );
    }
    assert.equal(res.stats.questPassives, 16);

    // All 9 fixed permanent campaign rewards are enabled in <Config>.
    const expectedEnabledKeys = [
      "questAct 1ClearfellBeira",
      "questAct 1FreythornKing In The Mists",
      "questAct 1Ogham ManorCandlemass",
      "questAct 2Spires of DesharSisters of Garukhan Shrine",
      "questAct 3Azak BogIgnagduk",
      "questAct 3Jiquani's MachinariumBlackjaw",
      "questAct 4Eye of HinekoraSilent Hall",
      "questInterlude 2Khari CrossingMolten Shrine",
      "questInterlude 3Kriar VillageLythara",
    ];
    for (const key of expectedEnabledKeys) {
      const escapedKey = key.replaceAll("'", "&apos;");
      assert.ok(
        res.xml.includes(`<Input name="${escapedKey}" boolean="true"/>`),
        `Expected fixed quest reward '${key}' enabled in <Config>`,
      );
    }

    // Choice rewards with null overrides must NOT be guessed and must surface an explicit warning.
    assert.ok(
      res.xml.includes(
        '<Input name="questAct 4Halls Of The DeadNgamahu&apos;s Test" string="None"/>',
      ),
    );
    const choiceWarn = res.warnings.find((w) => w.includes("null skill_overrides"));
    assert.ok(
      choiceWarn !== undefined,
      "Expected explicit warning for null choice quest overrides",
    );
    assert.ok(choiceWarn.includes("7 campaign choice quest reward(s)"));
    assert.ok(choiceWarn.includes("Tattoo of Ngamahu"));
    assert.ok(choiceWarn.includes("Tattoo of Tawhoa"));
    assert.ok(choiceWarn.includes("Tattoo of Tasalio"));
    assert.ok(choiceWarn.includes("Clan Relics"));
    assert.ok(choiceWarn.includes("Venom Draught"));
    assert.ok(choiceWarn.includes("Karui Lesson"));
    assert.ok(choiceWarn.includes("Goddess of Justice"));
  });

  it("resolves choice quest rewards when non-null skill_overrides are present and excludes them from <AttributeOverride>", () => {
    const res = convertWeGameBundleToPob2Xml(
      buildSampleWeGameBundle({
        "7855": { grantedStrength: 5, stats: ["+5 to Strength"] },
        "30762": { grantedDexterity: 5 },
        "61559": { grantedIntelligence: 5 },
        "22820": null,
        "52660": null,
        "61963": null,
        "64768": null,
      }),
      { questRewards: SAMPLE_QUEST_REWARDS },
    );

    assert.ok(
      res.xml.includes(
        '<Input name="questAct 4Halls Of The DeadNgamahu&apos;s Test" string="+5 to Strength"/>',
      ),
    );
    assert.ok(
      res.xml.includes(
        '<Input name="questAct 4Halls Of The DeadTawhoa&apos;s Test" string="+5 to Dexterity"/>',
      ),
    );
    assert.ok(
      res.xml.includes(
        '<Input name="questAct 4Halls Of The DeadTasalio&apos;s Test" string="+5 to Intelligence"/>',
      ),
    );
    // Quest tattoo hashes must never pollute <AttributeOverride>.
    const attrOverrideLine = /<AttributeOverride[^>]*\/>/.exec(res.xml)?.[0] ?? "";
    assert.equal(attrOverrideLine.includes("7855"), false);
    assert.equal(attrOverrideLine.includes("30762"), false);
    assert.equal(attrOverrideLine.includes("61559"), false);
    assert.ok(attrOverrideLine.includes("4527"));
    assert.ok(attrOverrideLine.includes("3446"));
    // Only the 4 remaining null choices are warned.
    const choiceWarn = res.warnings.find((w) => w.includes("null skill_overrides"));
    assert.ok(choiceWarn !== undefined);
    assert.ok(choiceWarn.includes("4 campaign choice quest reward(s)"));
  });

  it("works cleanly without questRewards metadata (fallback keys) and avoids double-counting hybrid quest_stats", () => {
    const resFallback = convertWeGameBundleToPob2Xml(buildSampleWeGameBundle({ "7855": null }), {});
    assert.ok(
      resFallback.xml.includes(
        '<Input name="questAct 1FreythornKing In The Mists" boolean="true"/>',
      ),
    );
    assert.ok(
      resFallback.xml.includes(
        '<Input name="questInterlude 3Kriar VillageLythara" boolean="true"/>',
      ),
    );

    const resHybrid = convertWeGameBundleToPob2Xml(buildSampleWeGameBundle({}, ["+30 to Spirit"]), {
      questRewards: SAMPLE_QUEST_REWARDS,
    });
    // "+30 to Spirit" matched by Freythorn; must not leak into customMods.
    assert.equal(resHybrid.xml.includes('name="customMods"'), false);
  });

  it("merges stats and granted* without early return and warns explicitly on untranslated override stat lines", () => {
    const bundle = buildSampleWeGameBundle({
      // Both stats and grantedStrength present, plus one untranslated Chinese line.
      "7855": {
        stats: ["+5% to Fire Resistance", "未知的测试未翻译词缀数值+99"],
        grantedStrength: 5,
      },
      // Duplicate +5 to Strength across stats and grantedStrength must deduplicate cleanly.
      "30762": {
        stats: ["+5 to Dexterity"],
        grantedDexterity: 5,
      },
    });
    const res = convertWeGameBundleToPob2Xml(bundle, {
      questRewards: SAMPLE_QUEST_REWARDS,
    });
    assert.ok(
      res.warnings.some((w) => w.includes("untranslated skill_overrides stat line")),
      `Expected explicit untranslated override warning, got: ${res.warnings.join(" | ")}`,
    );
    // Both "+5% to Fire Resistance" (from stats) and "+5 to Strength" (from grantedStrength) must survive.
    assert.ok(res.xml.includes("+5% to Fire Resistance"), res.xml);
    assert.ok(res.xml.includes("+5 to Strength"), res.xml);
    // "+5 to Dexterity" appears once (deduplicated across stats + grantedDexterity).
    const dexMatches = res.xml.match(/\+5 to Dexterity/g) ?? [];
    assert.equal(dexMatches.length, 1);
  });

  it("pre-locks confirmed fixed quest hashes in hybrid quest_stats payloads so identical-stat quests are not double-counted", () => {
    // Only Ignagduk (14354, +30 Spirit) is in hashes, while legacy quest_stats also echoes "+30 to Spirit".
    // Without pre-locking, the solver would pick Freythorn (+30 Spirit) and merge would also enable Ignagduk (+60 total).
    const bundleSingle = {
      format: "wegame",
      version: 1,
      role: { level: 93, class_name: "Master at Arms" },
      talent_tree: {
        hashes: [50042, 34463, 14354],
        skill_overrides: {},
        specialisations: { set1: [], set2: [], set3: [] },
        quest_stats: ["+30 to Spirit"],
      },
      equipments: [],
      skills: [],
    };
    const resSingle = convertWeGameBundleToPob2Xml(bundleSingle, {
      questRewards: SAMPLE_QUEST_REWARDS,
    });
    assert.ok(
      resSingle.xml.includes('<Input name="questAct 3Azak BogIgnagduk" boolean="true"/>'),
      resSingle.xml,
    );
    assert.ok(
      resSingle.xml.includes(
        '<Input name="questAct 1FreythornKing In The Mists" boolean="false"/>',
      ),
      `Freythorn must remain false when Ignagduk already absorbed +30 to Spirit:\n${resSingle.xml}`,
    );
    assert.equal(resSingle.xml.includes('name="customMods"'), false);

    // When quest_stats has "+60 to Spirit" alongside hash 14354, Ignagduk absorbs +30 and Freythorn solves the remaining +30.
    const bundleDouble = {
      format: "wegame",
      version: 1,
      role: { level: 93, class_name: "Master at Arms" },
      talent_tree: {
        hashes: [50042, 34463, 14354],
        skill_overrides: {},
        specialisations: { set1: [], set2: [], set3: [] },
        quest_stats: ["+60 to Spirit"],
      },
      equipments: [],
      skills: [],
    };
    const resDouble = convertWeGameBundleToPob2Xml(bundleDouble, {
      questRewards: SAMPLE_QUEST_REWARDS,
    });
    assert.ok(resDouble.xml.includes('<Input name="questAct 3Azak BogIgnagduk" boolean="true"/>'));
    assert.ok(
      resDouble.xml.includes('<Input name="questAct 1FreythornKing In The Mists" boolean="true"/>'),
    );
    assert.equal(resDouble.xml.includes('name="customMods"'), false);
  });
});
