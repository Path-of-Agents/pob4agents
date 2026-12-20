// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  ablateItemAffixes,
  createTransportWorkerAdapter,
  runWhatIf,
} from "@pob4agents/analyzer";
import { ok } from "@pob4agents/core";
import { SQUIRE_ASCENDANCY_NODE_ID } from "@pob4agents/game-data";
import { SquireSummarySchema } from "@pob4agents/schema";
import type { WheelPackageCandidate } from "@pob4agents/solvers";
import { measureFromWhatIf, readBaselineContext } from "../src/ablate/eval.js";
import { enrichItemAblationSacrifice } from "../src/eval/items_sacrifice.js";
import { buildSquireAuditFindings, inspectSquireSummary } from "../src/squire.js";
import { evaluateWheelPackagesFromBatch } from "../src/tree/plan_eval.js";
import { parseItemAttrProfile, planSafeEquipOrder } from "../src/what_if/equip_order.js";

function makeMockWorker(
  handlers: Readonly<
    Record<string, (params: Readonly<Record<string, unknown>>) => Record<string, unknown>>
  >,
): AnalyzerWorker {
  return createTransportWorkerAdapter({
    start: async () => ok(undefined),
    request: async (req) => {
      const fn = Object.hasOwn(handlers, req.method) ? handlers[req.method] : undefined;
      const result = fn !== undefined ? fn(req.params ?? {}) : {};
      return ok({ id: req.id, result, durationMs: 0 });
    },
    health: async () => ok({ ready: true, backend: "mock" }),
    close: async () => {},
  });
}

describe("ISS #2656 EHP jump in what-if & tree plan_eval, equip_order, item sacrifice & Squire Phase 1.5", () => {
  it("falls back to minMaxHitPct in plan_eval when TotalEHP jumps non-monotonically", () => {
    const wheels: WheelPackageCandidate[] = [
      {
        key: "wheel:bogus_jump",
        wheelId: "W1",
        groupId: 1,
        notableIds: [101],
        notableNames: ["Fake EHP Jump"],
        pathNodeIds: [101],
        pointsNeeded: 2,
      },
      {
        key: "wheel:real_tank",
        wheelId: "W2",
        groupId: 2,
        notableIds: [202],
        notableNames: ["Real Tank Wheel"],
        pathNodeIds: [202],
        pointsNeeded: 2,
      },
    ];
    const baseStats: Record<string, number> = {
      CombinedDPS: 100_000,
      TotalEHP: 40_000,
      Life: 2_500,
      PhysicalMaximumHitTaken: 10_000,
      FireMaximumHitTaken: 20_000,
      ColdMaximumHitTaken: 20_000,
      LightningMaximumHitTaken: 20_000,
      ChaosMaximumHitTaken: 12_000,
    };
    const resultsByKey = new Map<string, Record<string, number>>([
      [
        "wheel:bogus_jump",
        {
          ...baseStats,
          TotalEHP: 48_000, // +20% bogus jump
          Life: 2_300,
          PhysicalMaximumHitTaken: 9_200, // -8% real minMaxHit drop
        },
      ],
      [
        "wheel:real_tank",
        {
          ...baseStats,
          TotalEHP: 43_000, // +7.5% monotonic gain
          Life: 2_700,
          PhysicalMaximumHitTaken: 10_800, // +8% real minMaxHit gain
        },
      ],
    ]);

    const warnings: string[] = [];
    const ranked = evaluateWheelPackagesFromBatch(
      wheels,
      baseStats,
      resultsByKey,
      "TotalEHP",
      "CombinedDPS",
      warnings,
    );
    assert.equal(ranked[0]?.wheelId, "W2");
    assert.ok(warnings.some((w) => w.includes("ISS #2656")));
  });

  it("emits ISS #2656 EHP non-monotonic warning in runWhatIf when TotalEHP and minMaxHit invert", async () => {
    let swapped = false;
    const worker = makeMockWorker({
      get_build_info: () => ({ level: 90, treeVersion: "1_0" }),
      get_build_header: () => ({}),
      get_sidebar: () => ({ warnings: [] }),
      export_code: () => ({ code: "base-code" }),
      import_code: () => {
        swapped = false;
        return { ok: true };
      },
      set_config: () => {
        swapped = true;
        return { changed: true };
      },
      get_stats: () => ({
        stats: swapped
          ? {
              CombinedDPS: 100_000,
              TotalEHP: 43_000, // +7.5% upward jump
              Life: 2_200,
              PhysicalMaximumHitTaken: 9_000, // -10% drop
            }
          : {
              CombinedDPS: 100_000,
              TotalEHP: 40_000,
              Life: 2_500,
              PhysicalMaximumHitTaken: 10_000,
            },
      }),
    });

    const res = await runWhatIf(worker, { configKey: "testToggle", configValue: true });
    assert.ok(res.warnings?.some((w) => w.includes("[ehp-non-monotonic]")));
  });

  it("does NOT false-alarm in runWhatIf or ablate measureFromWhatIf when minMaxHit is unchanged (Phys 10000->10000, Fire 20000->18000, EHP 50000->49800)", async () => {
    let swapped = false;
    const baseStats = {
      CombinedDPS: 100_000,
      TotalEHP: 50_000,
      Life: 2_500,
      PhysicalMaximumHitTaken: 10_000,
      FireMaximumHitTaken: 20_000,
      ColdMaximumHitTaken: 20_000,
      LightningMaximumHitTaken: 20_000,
      ChaosMaximumHitTaken: 15_000,
    };
    const afterStats = {
      ...baseStats,
      TotalEHP: 49_800,
      FireMaximumHitTaken: 18_000,
    };
    const worker = makeMockWorker({
      get_build_info: () => ({ level: 90, treeVersion: "1_0" }),
      get_build_header: () => ({}),
      get_sidebar: () => ({ warnings: [] }),
      export_code: () => ({ code: "base-code" }),
      import_code: () => {
        swapped = false;
        return { ok: true };
      },
      set_config: () => {
        swapped = true;
        return { changed: true };
      },
      get_stats: () => ({ stats: swapped ? afterStats : baseStats }),
    });

    const res = await runWhatIf(worker, { configKey: "testToggle", configValue: true });
    assert.equal(res.warnings?.some((w) => w.includes("[ehp-non-monotonic]")) ?? false, false);

    const measurement = measureFromWhatIf(res, readBaselineContext(baseStats));
    assert.equal(measurement.ehpMonotonicityWarning, undefined);
  });

  it("plans greedy/exact safe equip order for 2..6 swaps and flags cyclic attribute deadlocks", () => {
    const prof = parseItemAttrProfile(
      "Rarity: Rare\nTitan Plate\nRequirements:\nLevel: 72\nStr: 150\n--------\n+35 to Strength\n+15 to all Attributes",
    );
    assert.equal(prof.reqStr, 150);
    assert.equal(prof.reqLevel, 72);
    assert.equal(prof.bonusStr, 50);
    assert.equal(prof.bonusDex, 15);

    const zhProf = parseItemAttrProfile("+30 力量\n+20 敏捷\n+15 全属性");
    assert.equal(zhProf.bonusStr, 45);
    assert.equal(zhProf.bonusDex, 35);
    assert.equal(zhProf.bonusInt, 15);

    // Order [Body Armour, Ring 1] fails intermediate Str (130 < 150), while [Ring 1, Body Armour] succeeds (130+40=170 >= 150).
    const reorder = planSafeEquipOrder(
      [
        {
          slot: "Body Armour",
          oldItemRaw: "Rarity: Rare\nOld Chest\nRequirements:\nStr: 100\n--------\n+10 to Strength",
          newItemRaw:
            "Rarity: Rare\nNew Chest\nRequirements:\nStr: 150\n--------\n+100 to Maximum Life",
        },
        {
          slot: "Ring 1",
          oldItemRaw: "Rarity: Rare\nOld Ring\n--------\n+20% to Fire Resistance",
          newItemRaw: "Rarity: Rare\nNew Ring\n--------\n+40 to Strength",
        },
      ],
      { str: 130, dex: 100, int: 100, level: 85 },
    );
    assert.equal(reorder.checked, true);
    assert.equal(reorder.originalOrderSafe, false);
    assert.equal(reorder.hasSafeOrder, true);
    assert.equal(reorder.deadlock, false);
    assert.deepEqual(
      reorder.recommendedOrder.map((s) => s.slot),
      ["Ring 1", "Body Armour"],
    );
    assert.ok(reorder.warning?.includes("[equip-order]"));

    // Cyclic deadlock: swapping Ring 1 loses Str needed by old/new Body Armour, swapping Body Armour needs Dex from new Ring 1.
    const cyclic = planSafeEquipOrder(
      [
        {
          slot: "Body Armour",
          oldItemRaw:
            "Rarity: Rare\nOld Chest\nRequirements:\nStr: 120\n--------\n+30 to Dexterity",
          newItemRaw: "Rarity: Rare\nNew Chest\nRequirements:\nDex: 130\n--------\n+30 to Strength",
        },
        {
          slot: "Ring 1",
          oldItemRaw: "Rarity: Rare\nOld Ring\n--------\n+30 to Strength",
          newItemRaw: "Rarity: Rare\nNew Ring\n--------\n+30 to Dexterity",
        },
      ],
      { str: 125, dex: 105, int: 100, level: 85 },
    );
    assert.equal(cyclic.deadlock, true);
    assert.equal(cyclic.hasSafeOrder, false);
    assert.ok(cyclic.warning?.includes("[equip-order-deadlock]"));

    // Out-of-range swap count (1 item) skips check cleanly.
    const single = planSafeEquipOrder([{ slot: "Ring 1", oldItemRaw: "", newItemRaw: "" }], {
      str: 100,
      dex: 100,
      int: 100,
    });
    assert.equal(single.checked, false);
  });

  it("ranks Reforge/Annul sacrifice costs, Sinistral/Dextral sideRisk, Forgemark advice, and Whittling alert", () => {
    const rawItem = [
      "Rarity: Rare",
      "Tempest Band",
      "Ruby Ring",
      "--------",
      "Implicits: 1",
      "+25% to Fire Resistance",
      '{ Prefix Modifier "Vigorous" (Tier: 1) }',
      "+120 to Maximum Life",
      '{ Prefix Modifier "Beryl" (Tier: 5) }',
      "+18 to Maximum Mana",
      '{ Suffix Modifier "of the Tempest" (Tier: 1) }',
      "{fractured}+38% to Lightning Resistance",
      '{ Suffix Modifier "of the Abyss" (Tier: 2) }',
      "{desecrated}+32 to Spirit",
    ].join("\n");

    const rows = [
      {
        lineIndex: 5,
        section: "implicit" as const,
        affixLine: "+25% to Fire Resistance",
        marginalDps: 0,
        marginalDpsPct: 0,
        marginalEhp: 2000,
        marginalEhpPct: 5,
        marginalLife: 0,
        marginalSpirit: 0,
        isLoadBearing: true,
      },
      {
        lineIndex: 7,
        section: "explicit" as const,
        affixLine: "+120 to Maximum Life",
        marginalDps: 0,
        marginalDpsPct: 0,
        marginalEhp: 4000,
        marginalEhpPct: 10,
        marginalLife: 120,
        marginalSpirit: 0,
        isLoadBearing: true,
      },
      {
        lineIndex: 9,
        section: "explicit" as const,
        affixLine: "+18 to Maximum Mana",
        marginalDps: 0,
        marginalDpsPct: 0,
        marginalEhp: 100,
        marginalEhpPct: 0.2,
        marginalLife: 0,
        marginalSpirit: 0,
        isLoadBearing: false,
      },
      {
        lineIndex: 11,
        section: "explicit" as const,
        affixLine: "{fractured}+38% to Lightning Resistance",
        marginalDps: 0,
        marginalDpsPct: 0,
        marginalEhp: 5000,
        marginalEhpPct: 12,
        marginalLife: 0,
        marginalSpirit: 0,
        isLoadBearing: true,
      },
      {
        lineIndex: 13,
        section: "explicit" as const,
        affixLine: "{desecrated}+32 to Spirit",
        marginalDps: 12000,
        marginalDpsPct: 12,
        marginalEhp: 0,
        marginalEhpPct: 0,
        marginalLife: 0,
        marginalSpirit: 32,
        isLoadBearing: true,
      },
    ];

    const enriched = enrichItemAblationSacrifice(rawItem, rows, {
      affixHints: [
        { lineText: "+120 to Maximum Life", affixSide: "prefix", requiredLevel: 64 },
        { lineText: "+18 to Maximum Mana", affixSide: "prefix", requiredLevel: 12 },
        {
          lineText: "+38% to Lightning Resistance",
          affixSide: "suffix",
          lockStatus: "fractured",
          requiredLevel: 72,
        },
        {
          lineText: "+32 to Spirit",
          affixSide: "suffix",
          lockStatus: "desecrated",
          requiredLevel: 80,
        },
      ],
    });

    const manaRow = enriched.rows.find((r) => r.affixLine.includes("Maximum Mana"));
    const fractRow = enriched.rows.find((r) => r.affixLine.includes("Lightning Resistance"));
    assert.equal(manaRow?.sacrificeRank, 1); // cheapest explicit to sacrifice
    assert.equal(fractRow?.sacrificeRank, undefined); // fractured cannot be annulled
    assert.equal(enriched.analysis.sideRisk.recommendedLockOmen, "Sinistral");
    assert.ok(enriched.analysis.sideRisk.forgemarkAdvice.includes("分裂词缀"));
    assert.equal(enriched.analysis.whittlingTargetAlert?.risk, "safe_junk");
    assert.equal(enriched.analysis.whittlingTargetAlert?.minRequiredLevel, 12);

    // Brick-risk whittling when lowest requiredLevel is a load-bearing Spirit affix
    const brickEnriched = enrichItemAblationSacrifice(rawItem, rows, {
      affixHints: [
        { lineText: "+120 to Maximum Life", affixSide: "prefix", requiredLevel: 64 },
        { lineText: "+18 to Maximum Mana", affixSide: "prefix", requiredLevel: 50 },
        {
          lineText: "+32 to Spirit",
          affixSide: "suffix",
          lockStatus: "desecrated",
          requiredLevel: 10,
        },
      ],
    });
    assert.equal(brickEnriched.analysis.whittlingTargetAlert?.risk, "brick_risk");
    assert.ok(brickEnriched.analysis.whittlingTargetAlert?.message.includes("削减高危"));
  });

  it("preserves Life/Spirit deltas in ablateItemAffixes trade_eval_batch mode", async () => {
    const rawItem = [
      "Rarity: Rare",
      "Spirit Ring",
      "Ruby Ring",
      "--------",
      "Implicits: 0",
      "+90 to Maximum Life",
      "+30 to Spirit",
    ].join("\n");
    const worker = makeMockWorker({
      get_build_info: () => ({ level: 90, treeVersion: "1_0" }),
      get_build_header: () => ({}),
      get_sidebar: () => ({ warnings: [] }),
      get_stats: () => ({
        stats: { CombinedDPS: 100_000, TotalEHP: 40_000, Life: 2500, Spirit: 130 },
      }),
      trade_eval_items: () => ({
        results: [
          { valid: true, dpsPct: 0, ehpPct: -4, lifeDelta: -90, spiritDelta: 0 },
          { valid: true, dpsPct: -8, ehpPct: 0, lifeDelta: 0, spiritDelta: -30 },
        ],
      }),
    });
    const res = await ablateItemAffixes(worker, { slot: "Ring 1", rawItemText: rawItem });
    const spiritRow = res.ablations.find((a) => a.affixLine.includes("Spirit"));
    const lifeRow = res.ablations.find((a) => a.affixLine.includes("Life"));
    assert.equal(spiritRow?.marginalSpirit, 30);
    assert.equal(lifeRow?.marginalLife, 90);
    assert.ok(res.sacrificeAnalysis !== undefined);
  });

  it("Summon Squire Phase 1.5 flags weapon mismatch, non-attack gem, Holyflame Link & attr risk with zero fake DPS", () => {
    const summary = inspectSquireSummary({
      buildInfo: { level: 70 },
      treePayload: { allocatedNodes: [SQUIRE_ASCENDANCY_NODE_ID] },
      itemsPayload: {
        activeItemSetId: 1,
        itemSets: [
          { id: 1, title: "Default" },
          { id: 2, title: "[Squire] Default" },
        ],
        squireItemSets: [
          {
            id: 2,
            title: "[Squire] Default",
            slots: [
              { name: "Weapon 1", selItemId: 10 },
              { name: "Body Armour", selItemId: 11 },
            ],
          },
        ],
        items: [
          { id: 10, name: "Iron Maul", type: "Two Hand Mace", baseName: "Great Maul" },
          {
            id: 11,
            name: "Heavy Plate",
            type: "Body Armour",
            baseName: "Vaal Plate",
            raw: "Rarity: Rare\nHeavy Plate\nRequirements:\nLevel: 78\nStr: 165\n--------\n+120 to Maximum Life",
          },
        ],
      },
      skillsPayload: {
        groups: [
          {
            index: 1,
            enabled: true,
            gems: [
              {
                skillId: "SquireCompanionPlayer",
                nameSpec: "Summon Squire",
                level: 20,
                isSupport: false,
              },
              { nameSpec: "Lightning Arrow", level: 20, isSupport: false }, // bow skill with mace!
              { nameSpec: "Spark", level: 20, isSupport: false }, // non-attack spell!
            ],
          },
          {
            index: 2,
            enabled: true,
            gems: [{ nameSpec: "Holyflame Link", level: 20, isSupport: false }],
          },
        ],
      },
    });

    assert.ok(summary !== undefined);
    assert.equal(SquireSummarySchema.safeParse(summary).success, true);
    assert.equal(summary.holyflameLinkDetected, true);
    const findings = buildSquireAuditFindings(summary);
    const cats = new Set(findings.map((f) => f.category));
    assert.ok(cats.has("squire_weapon_skill_mismatch"));
    assert.ok(cats.has("squire_non_attack_gem"));
    assert.ok(cats.has("squire_holyflame_link_unsimulated"));
    assert.ok(cats.has("squire_attr_requirement_risk"));
    // Zero fake DPS estimation fields exist on SquireSummary.
    assert.equal(Object.hasOwn(summary, "estimatedDps"), false);
  });
});
