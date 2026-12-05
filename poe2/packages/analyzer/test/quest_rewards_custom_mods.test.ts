// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { auditCampaignQuestRewards } from "@pob4agents/analyzer";
import { extractActiveCustomModLines, extractNormalizedCustomMods } from "../src/custom_mods.js";

const SAMPLE_QUEST_METADATA = [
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
    key: "questInterlude 2QimahSeven Pillars",
    act: "Interlude 2",
    area: "Qimah",
    info: "Seven Pillars",
    options: ["+5% to all Elemental Resistances", "3% increased Movement Speed"],
    hasOptions: true,
  },
] as const;

describe("auditCampaignQuestRewards customMods accounting and boundary guards", () => {
  it("does not double-count a single +30 to Spirit across two +30 Spirit quests", () => {
    const audit = auditCampaignQuestRewards(
      {
        customMods: "+30 to Spirit",
      },
      { questMetadata: SAMPLE_QUEST_METADATA },
    );

    const missedKeys = audit.missedRewards.map((r) => r.key);
    assert.equal(missedKeys.includes("questAct 1FreythornKing In The Mists"), false);
    assert.equal(missedKeys.includes("questAct 3Azak BogIgnagduk"), true);
    assert.equal(audit.missingSpiritTotal, 30);
  });

  it("blocks substring collisions (125% vs 25% Stun Threshold, 23% vs 3% Movement Speed)", () => {
    const audit = auditCampaignQuestRewards(
      {
        customMods: "125% increased Stun Threshold\n23% increased Movement Speed",
      },
      { questMetadata: SAMPLE_QUEST_METADATA },
    );

    const missedKeys = audit.missedRewards.map((r) => r.key);
    assert.equal(missedKeys.includes("questAct 3Venom CryptsVenom Draught"), true);
    assert.equal(missedKeys.includes("questInterlude 2QimahSeven Pillars"), true);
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
        questMetadata: SAMPLE_QUEST_METADATA,
        importedQuestStats: ["// +30 to Spirit", "# 3% increased Movement Speed"],
      },
    );
    assert.equal(audit.missedRewards.length, 5);
    assert.equal(audit.missingSpiritTotal, 60);
    assert.deepEqual(audit.missingResists, { Cold: 10 });
  });

  it("never falls through to inputs.customMods when top-level customMods is an all-disabled array or explicit empty string", () => {
    // Non-empty all-disabled array must NEVER leak inputs.customMods even in default mode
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
      { questMetadata: SAMPLE_QUEST_METADATA },
    );
    assert.equal(disabledArrayAudit.missedRewards.length, 5);
    assert.equal(disabledArrayAudit.missingSpiritTotal, 60);

    const explicitEmptyAudit = auditCampaignQuestRewards(
      {
        customMods: "",
        inputs: { customMods: "+30 to Spirit\n+10% to Cold Resistance" },
      },
      { questMetadata: SAMPLE_QUEST_METADATA },
    );
    assert.equal(explicitEmptyAudit.missedRewards.length, 5);
    assert.equal(explicitEmptyAudit.missingSpiritTotal, 60);

    // When top-level customMods is undefined, inputs.customMods IS consumed
    const undefinedTopAudit = auditCampaignQuestRewards(
      {
        inputs: { customMods: "+30 to Spirit\n+10% to Cold Resistance" },
      },
      { questMetadata: SAMPLE_QUEST_METADATA },
    );
    assert.equal(undefinedTopAudit.missingSpiritTotal, 30);
    assert.deepEqual(undefinedTopAudit.missingResists, {});
  });
});
