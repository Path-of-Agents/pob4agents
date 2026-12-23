// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatSummaryMarkdown } from "../src/cli/commands/builds/inspect_format.js";
import { formatAblationMarkdown } from "../src/cli/commands/craft/format.js";

describe("@pob4agents/pob2-cli — MoM survival summary & ablation formatting", () => {
  it("renders MoM survival dimensions (Mana/ManaUnreserved/LifeUnreserved/ManaRegen/MoM%) for MoM builds", () => {
    const md = formatSummaryMarkdown({
      build: { className: "Witch", ascendClassName: "Infernalist", level: 93 },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 3186.8,
      totalEhp: 12467.7,
      life: 1661,
      spirit: 181,
      defence: {
        EnergyShield: 142,
        Armour: 173,
        Evasion: 9,
        Mana: 4848,
        ManaUnreserved: 4848,
        LifeUnreserved: 235,
        ManaRegenRecovery: 308.3,
        ManaRecoup: 24,
        sharedMindOverMatter: 100,
        FireResist: 76,
        ColdResist: 76,
        LightningResist: 75,
        ChaosResist: 70,
      },
    });
    assert.ok(md.includes("- MoM Survival: MoM 100%"));
    assert.ok(md.includes("Mana 4848 (unres 4848)"));
    assert.ok(md.includes("LifeUnreserved 235/1661"));
    assert.ok(md.includes("ManaRegen 308.3/s"));
    assert.ok(md.includes("ManaRecoup 24%"));
  });

  it("omits MoM survival line for standard non-MoM builds (preserves existing summary output)", () => {
    const md = formatSummaryMarkdown({
      build: { className: "Warrior", ascendClassName: "Titan", level: 90 },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 85000,
      totalEhp: 42000,
      life: 3200,
      spirit: 100,
      defence: {
        Armour: 14000,
        Mana: 420,
        ManaUnreserved: 380,
        LifeUnreserved: 3200,
        ManaRegenRecovery: 18.5,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 40,
      },
    });
    assert.equal(md.includes("MoM Survival"), false);
    assert.equal(md.includes("Mana Pool"), false);
  });

  it("renders dMana and dManaRegen in affix ablation markdown when non-zero", () => {
    const md = formatAblationMarkdown({
      slot: "Body Armour",
      itemName: "Dire Guardian",
      evaluationMode: "trade_eval_batch",
      baselineDps: 3186.8,
      baselineEhp: 12467.7,
      ablations: [
        {
          rank: 1,
          section: "explicit",
          affixLine: "+95 to maximum Energy Shield",
          marginalDpsPct: 9.51,
          marginalEhpPct: 9.12,
          marginalLife: 0,
          marginalSpirit: 0,
          marginalMana: 475,
          marginalManaRegen: 30.2,
          isLoadBearing: true,
          affixSide: "prefix",
          sacrificeRank: 5,
        },
        {
          rank: 2,
          section: "explicit",
          affixLine: "+20% to Chaos Resistance",
          marginalDpsPct: 0,
          marginalEhpPct: 4.23,
          marginalLife: 0,
          marginalSpirit: 0,
          marginalMana: 0,
          marginalManaRegen: 0,
          isLoadBearing: false,
          affixSide: "suffix",
          sacrificeRank: 1,
        },
      ],
    });
    assert.ok(md.includes("dMana +475 | dManaRegen +30.2/s"));
    const chaosLine = md.split("\n").find((l) => l.includes("Chaos Resistance")) ?? "";
    assert.equal(chaosLine.includes("dMana"), false);
  });
});
