// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { auditCampaignQuestRewards } from "@pob4agents/analyzer";
import { matchQuestRewardsFromStats } from "@pob4agents/build-import/pure";
import { extractActiveCustomModLines, extractNormalizedCustomMods } from "../src/custom_mods.js";

const FULL_QUEST_METADATA = [
  {
    key: "questAct 1ClearfellBeira",
    act: "Act 1",
    area: "Clearfell",
    info: "Beira",
    stat: "+10% to Cold Resistance",
  },
  {
    key: "questAct 1FreythornKing In The Mists",
    act: "Act 1",
    area: "Freythorn",
    info: "King In The Mists",
    stat: "+30 to Spirit",
  },
  {
    key: "questAct 2Spires of DesharSisters of Garukhan Shrine",
    act: "Act 2",
    area: "Spires of Deshar",
    info: "Sisters of Garukhan Shrine",
    stat: "+10% to Lightning Resistance",
  },
  {
    key: "questAct 3Azak BogIgnagduk",
    act: "Act 3",
    area: "Azak Bog",
    info: "Ignagduk",
    stat: "+30 to Spirit",
  },
  {
    key: "questAct 3Venom CryptsVenom Draught",
    act: "Act 3",
    area: "Venom Crypts",
    info: "Venom Draught",
    options: [
      "25% increased Stun Threshold",
      "30% increased Elemental Ailment Threshold",
      "25% increased Mana Regeneration Rate",
    ],
    hasOptions: true,
  },
  {
    key: "questAct 3Jiquani's MachinariumBlackjaw",
    act: "Act 3",
    area: "Jiquani's Machinarium",
    info: "Blackjaw",
    stat: "+10% to Fire Resistance",
  },
  {
    key: "questAct 4Eye of HinekoraTribal Medicine",
    act: "Act 4",
    area: "Eye of Hinekora",
    info: "Tribal Medicine",
    options: [
      "30% increased Global Armour, Evasion and Energy Shield",
      "+15% of Armour also applies to Elemental Damage\n\tGain Deflection Rating equal to 12% of Evasion Rating\n\t12% faster start of Energy Shield Recharge",
    ],
    hasOptions: true,
  },
  {
    key: "questAct 4Halls Of The DeadTawhoa's Test",
    act: "Act 4",
    area: "Halls Of The Dead",
    info: "Tawhoa's Test",
    options: ["+5 to Dexterity", "+5% to Lightning Resistance"],
    hasOptions: true,
  },
  {
    key: "questAct 4Halls Of The DeadTasalio's Test",
    act: "Act 4",
    area: "Halls Of The Dead",
    info: "Tasalio's Test",
    options: ["+5 to Intelligence", "+5% to Cold Resistance"],
    hasOptions: true,
  },
  {
    key: "questAct 4Halls Of The DeadNgamahu's Test",
    act: "Act 4",
    area: "Halls Of The Dead",
    info: "Ngamahu's Test",
    options: ["+5 to Strength", "+5% to Fire Resistance"],
    hasOptions: true,
  },
  {
    key: "questInterlude 2QimahSeven Pillars",
    act: "Interlude 2",
    area: "Qimah",
    info: "Seven Pillars",
    options: [
      "+5% to all Elemental Resistances",
      "3% increased Movement Speed",
      "15% increased Global Armour, Evasion and Energy Shield",
      "+5 to all Attributes",
      "5% increased Experience Gain\n\t-5% to all Elemental Resistances\n\t3% reduced Movement Speed\n\t15% reduced Global Armour, Evasion and Energy Shield\n\t20% reduced Presence Area Of Effect\n\t12% reduced Cooldown Recovery Rate\n\t5% reduced Attributes",
    ],
    hasOptions: true,
  },
  {
    key: "questInterlude 3Kriar VillageLythara",
    act: "Interlude 3",
    area: "Kriar Village",
    info: "Lythara",
    stat: "+40 to Spirit",
  },
] as const;

describe("auditCampaignQuestRewards customMods accounting and boundary guards", () => {
  it("does not double-count a single +30 to Spirit and ignores unattributable +20 to Spirit without poisoning", () => {
    const single30 = auditCampaignQuestRewards(
      { customMods: "+30 to Spirit" },
      { questMetadata: FULL_QUEST_METADATA },
    );
    assert.equal(single30.missingSpiritTotal, 70);
    assert.equal(
      single30.missedRewards.some((r) => r.key === "questAct 1FreythornKing In The Mists"),
      false,
    );
    assert.equal(
      single30.missedRewards.some((r) => r.key === "questAct 3Azak BogIgnagduk"),
      true,
    );

    const plusExtra20 = auditCampaignQuestRewards(
      { customMods: "+30 to Spirit\n+20 to Spirit" },
      { questMetadata: FULL_QUEST_METADATA },
    );
    assert.equal(plusExtra20.missingSpiritTotal, 70);
  });

  it("keeps Beira satisfied when importedQuestStats has +10% Cold Resistance and customMods has extra +20% Cold Resistance", () => {
    const audit = auditCampaignQuestRewards(
      { customMods: "+20% to Cold Resistance" },
      {
        questMetadata: FULL_QUEST_METADATA,
        importedQuestStats: ["+10% to Cold Resistance"],
      },
    );
    assert.equal(
      audit.missedRewards.some((r) => r.key === "questAct 1ClearfellBeira"),
      false,
    );
    assert.equal(audit.missingResists.Cold ?? 0, 0);
  });

  it("preserves Blackjaw and Ngamahu (+5 Str) under Qimah Option 7 + Act 1-3 + Act 4 Tests + extra +15% Fire Resistance", () => {
    const lines = [
      "+5% to Fire Resistance",
      "+5% to Cold Resistance",
      "+5% to Lightning Resistance",
      "+5 to Strength",
      "+5 to Dexterity",
      "+5 to Intelligence",
      "15% increased Global Armour, Evasion and Energy Shield",
      "5% increased Experience Gain",
      "3% reduced Movement Speed",
      "20% reduced Presence Area Of Effect",
      "12% reduced Cooldown Recovery Rate",
      "5% reduced Attributes",
    ];
    const matched = matchQuestRewardsFromStats(
      lines,
      FULL_QUEST_METADATA.map((m) => ({
        configKey: m.key,
        useConfig: true,
        isPermanent: true,
        ...("stat" in m ? { stat: m.stat } : {}),
        ...("options" in m ? { options: m.options } : {}),
        ...("hasOptions" in m ? { hasOptions: m.hasOptions } : {}),
      })),
      { filteredCustomModLines: ["+15% to Fire Resistance"] },
    );
    const bools = new Map(matched.booleanEntries);
    const opts = new Map(matched.optionEntries);
    assert.equal(bools.get("questAct 3Jiquani's MachinariumBlackjaw"), true);
    assert.equal(bools.get("questAct 1ClearfellBeira"), true);
    assert.equal(bools.get("questAct 2Spires of DesharSisters of Garukhan Shrine"), true);
    assert.equal(opts.get("questAct 4Halls Of The DeadNgamahu's Test"), "+5 to Strength");
    assert.equal(opts.get("questAct 4Halls Of The DeadTawhoa's Test"), "+5 to Dexterity");
    assert.equal(opts.get("questAct 4Halls Of The DeadTasalio's Test"), "+5 to Intelligence");
    assert.ok(
      (opts.get("questInterlude 2QimahSeven Pillars") ?? "").includes(
        "5% increased Experience Gain",
      ),
    );

    const audit = auditCampaignQuestRewards(
      { customMods: "+15% to Fire Resistance" },
      { questMetadata: FULL_QUEST_METADATA, importedQuestStats: lines },
    );
    assert.equal(
      audit.missedRewards.some((r) => r.key === "questAct 3Jiquani's MachinariumBlackjaw"),
      false,
    );
    assert.equal(
      audit.missedRewards.some((r) => r.key === "questAct 4Halls Of The DeadNgamahu's Test"),
      false,
    );
    assert.equal(
      audit.missedRewards.some((r) => r.key === "questInterlude 2QimahSeven Pillars"),
      false,
    );
  });

  it("blocks substring/overshoot collisions (125% vs 25% Stun Threshold, 23% vs 3% Movement Speed)", () => {
    const audit = auditCampaignQuestRewards(
      {
        customMods: "125% increased Stun Threshold\n23% increased Movement Speed",
      },
      { questMetadata: FULL_QUEST_METADATA },
    );
    assert.equal(
      audit.missedRewards.some((r) => r.key === "questAct 3Venom CryptsVenom Draught"),
      true,
    );
    assert.equal(
      audit.missedRewards.some((r) => r.key === "questInterlude 2QimahSeven Pillars"),
      true,
    );
  });

  it("ignores PoB2 # and // comment lines in customMods and importedQuestStats", () => {
    const lines = extractActiveCustomModLines({
      customMods: "# +30 to Spirit\n// +10% to Cold Resistance\n+30 to Spirit\n   # comment",
    });
    assert.deepEqual(lines, ["+30 to Spirit"]);

    const audit = auditCampaignQuestRewards(
      {
        customMods: "# +30 to Spirit\n// +10% to Cold Resistance",
      },
      {
        questMetadata: FULL_QUEST_METADATA,
        importedQuestStats: ["// +30 to Spirit", "# 3% increased Movement Speed"],
      },
    );
    assert.equal(audit.missingSpiritTotal, 100);
    assert.deepEqual(audit.missingResists, { Cold: 10, Lightning: 10, Fire: 10 });
  });

  it("falls through on bridge.lua empty customMods: [] to sections, while blocking all-disabled non-empty arrays", () => {
    // Real PoB2 bridge.lua emits customMods: [] while placing <Input name="customMods"> inside sections[].items[]
    const sectionsAudit = auditCampaignQuestRewards(
      {
        customMods: [],
        sections: [
          {
            title: "Custom Modifiers",
            items: [
              {
                var: "customMods",
                value: "+30 to Spirit\n+10% to Cold Resistance",
              },
            ],
          },
        ],
      },
      { questMetadata: FULL_QUEST_METADATA },
    );
    assert.equal(sectionsAudit.missingSpiritTotal, 70);
    assert.equal(sectionsAudit.missingResists.Cold ?? 0, 0);
    assert.equal(
      sectionsAudit.missedRewards.some((r) => r.key === "questAct 1ClearfellBeira"),
      false,
    );

    // Non-empty array with all enabled: false must NEVER fall through to inputs.customMods
    assert.equal(
      extractNormalizedCustomMods({
        customMods: [{ title: "Default", enabled: false, text: "+30 to Spirit" }],
        inputs: { customMods: "+30 to Spirit\n+10% to Cold Resistance" },
      }),
      "",
    );
    const disabledArrayAudit = auditCampaignQuestRewards(
      {
        customMods: [{ title: "Default", enabled: false, text: "+30 to Spirit" }],
        inputs: { customMods: "+30 to Spirit\n+10% to Cold Resistance" },
      },
      { questMetadata: FULL_QUEST_METADATA },
    );
    assert.equal(disabledArrayAudit.missingSpiritTotal, 100);
    assert.deepEqual(disabledArrayAudit.missingResists, { Cold: 10, Lightning: 10, Fire: 10 });
  });

  it("handles opposing-sign cancellation across importedQuestStats + customMods and within pure customMods (Qimah Option 7)", () => {
    const qimahOpt7Full = [
      "+5% to Fire Resistance",
      "+5% to Cold Resistance",
      "+5% to Lightning Resistance",
      "+5 to Strength",
      "+5 to Dexterity",
      "+5 to Intelligence",
      "15% increased Global Armour, Evasion and Energy Shield",
      "5% increased Experience Gain",
      "3% reduced Movement Speed",
      "20% reduced Presence Area Of Effect",
      "12% reduced Cooldown Recovery Rate",
      "5% reduced Attributes",
    ];

    // M-H2-3 Repro 1: importedQuestStats has Qimah Option 7 + Acts 1-4; customMods adds cancelling "3% increased Movement Speed"
    const repro1 = auditCampaignQuestRewards(
      { customMods: "3% increased Movement Speed" },
      { questMetadata: FULL_QUEST_METADATA, importedQuestStats: qimahOpt7Full },
    );
    for (const key of [
      "questAct 1ClearfellBeira",
      "questAct 2Spires of DesharSisters of Garukhan Shrine",
      "questAct 3Jiquani's MachinariumBlackjaw",
      "questAct 4Eye of HinekoraTribal Medicine",
      "questAct 4Halls Of The DeadTawhoa's Test",
      "questAct 4Halls Of The DeadTasalio's Test",
      "questAct 4Halls Of The DeadNgamahu's Test",
      "questInterlude 2QimahSeven Pillars",
    ]) {
      assert.equal(
        repro1.missedRewards.some((r) => r.key === key),
        false,
        `Repro 1 must not falsely miss ${key}`,
      );
    }

    // M-H2-3 Repro 2: Blackjaw + Ngamahu (+5 Str) already checked in config; importedQuestStats has Qimah Option 7 + Beira + Sisters;
    // customMods adds cancelling "+5% to Fire Resistance" (driving combined Fire net to 0)
    const qimahWithoutBlackjaw = [
      "-5% to Fire Resistance",
      "+5% to Cold Resistance",
      "+5% to Lightning Resistance",
      "5% increased Experience Gain",
      "3% reduced Movement Speed",
      "15% reduced Global Armour, Evasion and Energy Shield",
      "20% reduced Presence Area Of Effect",
      "12% reduced Cooldown Recovery Rate",
      "5% reduced Attributes",
    ];
    const repro2 = auditCampaignQuestRewards(
      {
        inputs: {
          "questAct 3Jiquani's MachinariumBlackjaw": true,
          "questAct 4Halls Of The DeadNgamahu's Test": "+5 to Strength",
        },
        customMods: "+5% to Fire Resistance",
      },
      { questMetadata: FULL_QUEST_METADATA, importedQuestStats: qimahWithoutBlackjaw },
    );
    for (const key of [
      "questAct 1ClearfellBeira",
      "questAct 2Spires of DesharSisters of Garukhan Shrine",
      "questInterlude 2QimahSeven Pillars",
    ]) {
      assert.equal(
        repro2.missedRewards.some((r) => r.key === key),
        false,
        `Repro 2 must not falsely miss ${key}`,
      );
    }

    // M-H2-3 Repro 3: Pure customMods containing Qimah Option 7 + Beira + Sisters AND cancelling +5% Fire Res + 3% inc MS
    const repro3 = auditCampaignQuestRewards(
      {
        inputs: {
          "questAct 3Jiquani's MachinariumBlackjaw": true,
          "questAct 4Halls Of The DeadNgamahu's Test": "+5 to Strength",
        },
        customMods: [
          ...qimahWithoutBlackjaw,
          "+5% to Fire Resistance",
          "3% increased Movement Speed",
        ].join("\n"),
      },
      { questMetadata: FULL_QUEST_METADATA },
    );
    for (const key of [
      "questAct 1ClearfellBeira",
      "questAct 2Spires of DesharSisters of Garukhan Shrine",
      "questInterlude 2QimahSeven Pillars",
    ]) {
      assert.equal(
        repro3.missedRewards.some((r) => r.key === key),
        false,
        `Pure customMods cancellation must not falsely miss ${key}`,
      );
    }
  });

  it("requires a joint quest witness for composite customMods and synthesizes option fallback when options is empty", () => {
    const fourResistQuests = [
      {
        key: "questAct 3Jiquani's MachinariumBlackjaw",
        act: "Act 3",
        area: "Jiquani's Machinarium",
        info: "Blackjaw",
        stat: "+10% to Fire Resistance",
      },
      {
        key: "questAct 4Halls Of The DeadTasalio's Test",
        act: "Act 4",
        area: "Halls Of The Dead",
        info: "Tasalio's Test",
        options: ["+5 to Intelligence", "+5% to Cold Resistance"],
        hasOptions: true,
      },
      {
        key: "questAct 4Halls Of The DeadTawhoa's Test",
        act: "Act 4",
        area: "Halls Of The Dead",
        info: "Tawhoa's Test",
        options: ["+5 to Dexterity", "+5% to Lightning Resistance"],
        hasOptions: true,
      },
      {
        key: "questInterlude 2QimahSeven Pillars",
        act: "Interlude 2",
        area: "Qimah",
        info: "Seven Pillars",
        options: ["+5% to all Elemental Resistances", "3% increased Movement Speed"],
        hasOptions: true,
      },
    ] as const;

    // Each element individually can reach 10 (Fire=Blackjaw, Cold=Tasalio+Qimah, Light=Tawhoa+Qimah),
    // yet no compatible assignment yields (Fire=10, Cold=10, Light=10) simultaneously.
    const impossibleComposite = auditCampaignQuestRewards(
      { customMods: "+10% to all Elemental Resistances" },
      { questMetadata: fourResistQuests },
    );
    assert.equal(impossibleComposite.missedRewards.length, 4);

    // +5% to all Elemental Resistances has an exact joint witness (Qimah).
    const validComposite = auditCampaignQuestRewards(
      { customMods: "+5% to all Elemental Resistances" },
      { questMetadata: fourResistQuests },
    );
    assert.equal(
      validComposite.missedRewards.some((r) => r.key === "questInterlude 2QimahSeven Pillars"),
      false,
    );
    assert.equal(
      validComposite.missedRewards.some((r) => r.key === "questAct 3Jiquani's MachinariumBlackjaw"),
      true,
    );

    // hasOptions: true with empty options + stat still builds a matchable option choice
    const emptyOptionSpec = [
      {
        key: "questTestEmptyOpt",
        act: "Act 1",
        area: "Clearfell",
        info: "Single Fallback Option",
        stat: "+10% to Cold Resistance",
        options: [] as const,
        hasOptions: true,
      },
    ];
    const matchedEmptyOpt = auditCampaignQuestRewards(
      { customMods: "+10% to Cold Resistance" },
      { questMetadata: emptyOptionSpec },
    );
    assert.equal(matchedEmptyOpt.missedRewards.length, 0);
  });
});
