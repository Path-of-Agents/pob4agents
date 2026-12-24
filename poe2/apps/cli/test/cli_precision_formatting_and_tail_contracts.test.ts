// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspectItemText } from "@pob4agents/craft";
import { getGameDataStore, queryGameData } from "@pob4agents/game-store";
import { loadCraftEngine } from "../src/assets/data_loader.js";
import {
  formatNodePowerMarkdown,
  formatSummaryMarkdown,
} from "../src/cli/commands/builds/inspect_format.js";
import { formatTreeInspectMarkdown } from "../src/cli/commands/builds/tree_format.js";
import { formatTreeJewelRadarMarkdown } from "../src/cli/commands/builds/tree_radar_ws_format.js";
import { formatParetoMarkdown } from "../src/cli/commands/craft/rune_instill_helpers.js";
import { formatDataItemLines } from "../src/cli/commands/data_format.js";
import { captureCli } from "./support/cli.js";

describe("CLI precision formatting, suffix disambiguation, diacritic folding, and tree/rune tail contracts", () => {
  it("formats CI chaosImmune as Immune (CI) / 免疫 (CI) in summary Markdown", () => {
    const ciSummary = {
      build: { className: "Witch", ascendClassName: "Infernalist", level: 92 },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 90000,
      totalEhp: 45000,
      life: 1,
      spirit: 100,
      defence: {
        EnergyShield: 8200,
        PhysicalMaximumHitTaken: 8500,
        EleMaxHit: 24000,
        ChaosMaximumHitTaken: null,
        chaosImmune: true,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 100,
      },
    };
    const enMd = formatSummaryMarkdown(
      ciSummary,
      { esChaosCi: { isCI: true, chaosImmune: true } },
      "en",
    );
    const zhMd = formatSummaryMarkdown(
      ciSummary,
      { esChaosCi: { isCI: true, chaosImmune: true } },
      "zh-CN",
    );
    assert.ok(enMd.includes("MaxHit: Phys 8500 / Ele 24000 / Chaos Immune (CI)"));
    assert.ok(zhMd.includes("MaxHit: Phys 8500 / Ele 24000 / Chaos 免疫 (CI)"));
  });

  it("strips PoB2 color codes in formatNodePowerMarkdown and renders radar occupancy, rune mods, targetSocketIndex, and tree IDs", () => {
    const npMd = formatNodePowerMarkdown({
      stat: "CombinedDPS",
      topNodes: [
        {
          id: 5001,
          name: "^x33FF77Storm Weaver^7",
          powerStr: "^x33FF77+5.2% DPS^7",
          pathPowerStr: "^x77CCFF+2.6%^7",
          pathDist: 2,
        },
      ],
    });
    assert.ok(npMd.includes("Storm Weaver (#5001): +5.2% DPS | 2 pts | +2.6%/pt"));
    assert.equal(npMd.includes("^x"), false);
    assert.equal(npMd.includes("^7"), false);

    const radarMd = formatTreeJewelRadarMarkdown({
      discoveredSocketCount: 66,
      radiusEligibleSocketCount: 60,
      topologySource: "bridge_runtime",
      stage2EvaluatedCount: 1,
      r01Disclosure: "R-01 enforced.",
      candidates: [
        {
          rank: 1,
          jewelFamily: "Time-Lost",
          socketNodeId: 26725,
          allocated: true,
          occupied: true,
          equippedJewelName: "Viper Eye",
          overwriteWarning: "Replaces Viper Eye",
          prefilterScore: 18,
          affectedNodeCount: 12,
          allocatedInRadiusCount: 5,
          unallocatedNotablesInRadius: [],
          evaluatedInStage2: false,
          deltaDpsPct: 0,
          deltaEhpPct: 0,
        },
      ],
    }).join("\n");
    assert.ok(radarMd.includes("sockets=66, radius-eligible=60"));
    assert.ok(radarMd.includes("occupied: Viper Eye [OVERWRITE]"));

    const runeLines = formatDataItemLines("rune", {
      name: "Greater Iron Rune",
      zhCn: "高阶钢铁符文",
      kind: "rune",
      reqLevel: 40,
      isSocketBound: false,
      slots: {
        weapon: { stats: ["18% increased Physical Damage"], bonded: ["6% increased Attack Speed"] },
      },
    }).join("\n");
    assert.ok(runeLines.includes("18% increased Physical Damage"));
    assert.ok(runeLines.includes("Bonded: 6% increased Attack Speed"));

    const paretoMd = formatParetoMarkdown({
      kind: "rune",
      evalMode: "live_cow",
      metric: "TotalEHP",
      evaluatedCount: 34,
      slot: "Body Armour",
      targetSocketIndex: 1,
      filledOpenSocket: false,
      replacedRune: "Desert Rune",
      paretoFrontier: [],
      topCandidates: [],
      warnings: [],
    });
    assert.ok(paretoMd.includes("[Target Socket] #2 (index=1, replacing Desert Rune)"));

    const treeMd = formatTreeInspectMarkdown({
      className: "Witch",
      ascendClassName: "Infernalist",
      allocatedCount: 3,
      allocatedNodes: [54447, 12345, 67890],
      ascendancyNotables: [{ nodeId: 12345, name: "Altered Flesh", stats: ["20% taken as Fire"] }],
      keystones: [{ nodeId: 67890, name: "Chaos Inoculation", stats: ["Maximum Life becomes 1"] }],
    });
    assert.ok(treeMd.includes("Altered Flesh (#12345)"));
    assert.ok(treeMd.includes("Chaos Inoculation (#67890)"));
    assert.ok(treeMd.includes("Allocated node IDs (3): 54447, 12345, 67890"));
  });

  it("disambiguates of Archaeology/of the Arena/of Havoc suffixes without false prefix overflow and folds Mjolner -> Mjölner", async () => {
    const engine = loadCraftEngine({});
    const rareRingWithOfArchaeology = [
      "Rarity: RARE",
      "Storm Gyre",
      "Gold Ring",
      "Item Level: 82",
      "Prefix: {range:0.5}IncreasedLife7",
      "Suffix: {range:0.5}ItemFoundRarityIncrease3",
      "Implicits: 1",
      "12% increased Rarity of Items found",
      "+72 to maximum Life",
      "+68 to maximum Mana",
      "Adds 6 to 58 Lightning Damage to Attacks",
      "17% increased Rarity of Items found",
      "+34% to Fire Resistance",
      "+32% to Cold Resistance",
    ].join("\n");
    const rep = inspectItemText(rareRingWithOfArchaeology, engine);
    assert.equal(
      rep.prefixes.length,
      3,
      `expected 3 prefixes, got ${rep.prefixes.map((p) => p.rawText).join(" | ")}`,
    );
    assert.equal(
      rep.suffixes.length,
      3,
      `expected 3 suffixes, got ${rep.suffixes.map((s) => s.rawText).join(" | ")}`,
    );
    assert.ok(
      rep.suffixes.some((s) => s.rawText.includes("increased Rarity of Items found")),
      "of Archaeology rarity roll must be classified as suffix to avoid 4P+2S overflow",
    );
    assert.equal(
      rep.structuredWarnings.some((w) => w.code === "AFFIX_SLOT_OVERFLOW"),
      false,
    );

    const maceWithArenaAndHavoc = [
      "Rarity: RARE",
      "Skull Crusher",
      "Torment Club",
      "Item Level: 82",
      "--------",
      '{ Desecrated Modifier "of the Arena" (Tier: 1) }',
      "Generate 1 Glory when you kill an enemy",
      '{ Fractured Modifier "of Havoc" (Tier: 5) }',
      "21% increased Critical Hit Chance",
    ].join("\n");
    const maceRep = inspectItemText(maceWithArenaAndHavoc, engine);
    assert.equal(maceRep.prefixes.length, 0);
    assert.equal(maceRep.suffixes.length, 2);

    const store = getGameDataStore();
    const mjolner = queryGameData("unique", "Mjolner", { store, limit: 10 });
    assert.ok(
      mjolner.items.some((it) => String(it.name ?? "").includes("Mjölner")),
      `expected ASCII 'Mjolner' to match 'Mjölner', got: ${mjolner.items.map((i) => String(i.name ?? "")).join(", ")}`,
    );

    // Verify `rune inspect` outputs full modifier lines via CLI
    const runeRes = await captureCli(["rune", "inspect", "Iron Rune"]);
    assert.equal(runeRes.code, 0);
    assert.ok(runeRes.stdout.includes("Iron Rune"));
    assert.ok(runeRes.stdout.includes("[weapon]") || runeRes.stdout.includes("[armour]"));

    // Verify `what-if tree --remove` without ID or --tree-node returns structured invalid-args
    const badRemove = await captureCli(["what-if", "tree", "--remove"]);
    assert.equal(badRemove.code, 1);
    assert.ok(badRemove.stderr.includes("--remove requires --tree-node"));
  });
});
