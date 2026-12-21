// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ok } from "@pob4agents/core";
import { looksLikeAffinityGrantLine, normalizeAffinityLookupText } from "@pob4agents/game-data";
import { loadAffinityCatalogFromDir } from "@pob4agents/game-store";
import { buildAffinityAuditFindings } from "../src/audit/affinity_audit.js";
import { triageRedTextWithCookbook } from "../src/audit/red_text.js";
import {
  auditBuildAffinities,
  createTransportWorkerAdapter,
  loadCraftEngineFromDir,
  runDeepAudit,
} from "../src/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(THIS_DIR, "..", "..", "..", "..");
const ASSETS_DATA_DIR = path.join(POE2_ROOT, "assets", "data");

const affinityCatalog = loadAffinityCatalogFromDir(ASSETS_DATA_DIR);
const craftStore = loadCraftEngineFromDir(ASSETS_DATA_DIR).store;

function makeItem(
  slotName: string,
  itemName: string,
  lines: readonly string[],
  rarity = "RARE",
  extra?: { readonly inactive?: boolean | undefined; readonly shown?: boolean | undefined },
) {
  return {
    slotName,
    itemName,
    baseName: itemName,
    rarity,
    type: slotName,
    rawText: [`Rarity: ${rarity}`, itemName, "Implicits: 0", ...lines].join("\n"),
    ...(extra?.inactive !== undefined ? { inactive: extra.inactive } : {}),
    ...(extra?.shown !== undefined ? { shown: extra.shown } : {}),
  };
}

function makePaleSovereign(
  lines: readonly string[],
  slotName = "Jewel 40415",
  extra?: { readonly inactive?: boolean | undefined; readonly shown?: boolean | undefined },
) {
  return {
    slotName,
    itemName: "Pale Sovereign's Demand",
    baseName: "Diamond",
    rarity: "UNIQUE",
    type: "Jewel",
    rawText: [
      "Rarity: UNIQUE",
      "Pale Sovereign's Demand",
      "Diamond",
      "Implicits: 0",
      ...lines,
    ].join("\n"),
    ...(extra?.inactive !== undefined ? { inactive: extra.inactive } : {}),
    ...(extra?.shown !== undefined ? { shown: extra.shown } : {}),
  };
}

describe("Pale Sovereign's Demand affinity audit and build conflict detection", () => {
  it("returns null with zero regression when build has no Pale Sovereign jewel", () => {
    const res = auditBuildAffinities({
      equippedItems: [
        makeItem("Ring 1", "Ruby Ring", ["{tags:fire,resistance}+35% to Fire Resistance"]),
        makeItem("Helmet", "Greathelm", ["{tags:life}+80 to maximum Life"]),
      ],
      affinityCatalog,
      craftStore,
    });
    assert.equal(res, null);
    assert.deepEqual(buildAffinityAuditFindings(res), []);
  });

  it("counts at most +1 per eligible item and excludes Flasks, Charms, Jewels, and Swap weapons", () => {
    const equippedItems = [
      makePaleSovereign([
        "Grants Lesser Molten Affinity",
        "Grants Moderate Molten Affinity",
        "Grants Greater Molten Affinity",
      ]),
      makeItem("Ring 1", "Inferno Ring", [
        "{tags:fire,resistance}+35% to Fire Resistance",
        "{tags:fire,damage}Adds 10 to 20 Fire Damage to Attacks",
        "{tags:fire,damage}25% increased Fire Damage",
      ]),
      makeItem("Helmet", "Flame Crown", ["+32% to Fire Resistance"]),
      makeItem("Gloves", "Ember Grips", ["{tags:fire}+22% to Fire Resistance"]),
      makeItem("Weapon 1 Swap", "Swapped Torch", ["{tags:fire}40% increased Fire Damage"]),
      makeItem("Flask 1", "Ruby Flask", ["{tags:fire}+50% to Fire Resistance"]),
      makeItem("Charm 1", "Dousing Charm", ["{tags:fire}+25% to Fire Resistance"]),
      makeItem("Jewel 10001", "Ruby", ["{tags:fire}15% increased Fire Damage"]),
    ];

    const res = auditBuildAffinities({ equippedItems, affinityCatalog, craftStore });
    assert.ok(res !== null);
    assert.equal(res.hasPaleSovereign, true);
    assert.equal(res.eligibleSlotCount, 3);
    assert.equal(res.affinities.length, 3);

    const lesser = res.affinities.find((a) => a.tier === "lesser");
    const moderate = res.affinities.find((a) => a.tier === "moderate");
    const greater = res.affinities.find((a) => a.tier === "greater");
    assert.ok(lesser !== undefined && moderate !== undefined && greater !== undefined);

    assert.equal(lesser.matchedSlotCount, 3);
    assert.equal(lesser.unlockedThreshold, 3);
    assert.equal(lesser.nextThreshold, null);
    assert.equal(lesser.missingForNext, 0);

    assert.equal(moderate.matchedSlotCount, 3);
    assert.equal(moderate.unlockedThreshold, 3);
    assert.equal(moderate.nextThreshold, 4);
    assert.equal(moderate.missingForNext, 1);

    assert.equal(greater.matchedSlotCount, 3);
    assert.equal(greater.unlockedThreshold, 3);
    assert.equal(greater.maxThreshold, 7);
    assert.equal(greater.nextThreshold, 4);
    assert.deepEqual(
      greater.matchedSlots.map((s) => s.slotName),
      ["Ring 1", "Helmet", "Gloves"],
    );
  });

  it("preserves explicit mods starting with Armour/Energy Shield/Physical Damage while skipping keyed headers", () => {
    const equippedItems = [
      makePaleSovereign([
        "Grants Lesser Aegis Affinity",
        "Grants Lesser Impact Affinity",
        "Grants Lesser Resilience Affinity",
        "Grants Lesser Vitae Affinity",
      ]),
      makeItem("Helmet", "Unique Crown", [
        "Armour: 420",
        "Energy Shield: 180",
        "Energy Shield Recharge starts 30% faster",
      ]),
      makeItem("Body Armour", "Unique Plate", [
        "Physical Damage from Hits taken as Fire Damage",
        "Armour applies to Fire Damage",
        "Regenerate 1.5% of maximum Life per second",
      ]),
      // Only metadata headers (no matching explicit mods) -> must NOT count
      makeItem("Boots", "Plain Greaves", [
        "Armour: 300",
        "Evasion: 200",
        "Energy Shield: 100",
        "Block Chance: 25% (Energy Shield)",
      ]),
      // Explicit mod starting with Block Chance (no colon) -> must NOT be stripped
      makeItem("Weapon 2", "Lucky Buckler", [
        "Block Chance: 25%",
        "Block Chance is Lucky with Fire Damage",
      ]),
    ];

    const res = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign([
          "Grants Lesser Aegis Affinity",
          "Grants Lesser Impact Affinity",
          "Grants Lesser Resilience Affinity",
          "Grants Lesser Vitae Affinity",
          "Grants Lesser Molten Affinity",
        ]),
        ...equippedItems.slice(1),
      ],
      affinityCatalog,
      craftStore,
    });
    assert.ok(res !== null);
    const byKey = new Map(res.affinities.map((a) => [a.key, a]));
    assert.deepEqual(
      byKey.get("lesser_aegis")?.matchedSlots.map((s) => s.slotName),
      ["Helmet"],
    );
    assert.deepEqual(
      byKey.get("lesser_impact")?.matchedSlots.map((s) => s.slotName),
      ["Body Armour"],
    );
    assert.deepEqual(
      byKey.get("lesser_resilience")?.matchedSlots.map((s) => s.slotName),
      ["Body Armour"],
    );
    assert.deepEqual(
      byKey.get("lesser_vitae")?.matchedSlots.map((s) => s.slotName),
      ["Body Armour"],
    );
    assert.deepEqual(
      byKey.get("lesser_molten")?.matchedSlots.map((s) => s.slotName),
      ["Body Armour", "Weapon 2"],
    );
  });

  it("counts active WS2 swap weapons when shown and ignores inactive Pale Sovereign jewels", () => {
    const inactiveOnly = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign(["Grants Lesser Molten Affinity"], "Jewel 40415", { inactive: true }),
        makeItem("Helmet", "Flame Crown", ["{tags:fire}+30% to Fire Resistance"]),
      ],
      affinityCatalog,
      craftStore,
    });
    assert.equal(inactiveOnly, null);

    const ws2Active = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign(["Grants Lesser Molten Affinity"], "Jewel 40415", { shown: true }),
        makeItem("Weapon 1", "Hidden WS1 Wand", ["{tags:fire}30% increased Fire Damage"], "RARE", {
          shown: false,
        }),
        makeItem(
          "Weapon 1 Swap",
          "Active WS2 Staff",
          ["{tags:fire}45% increased Fire Damage"],
          "RARE",
          {
            shown: true,
          },
        ),
        makeItem("Helmet", "Flame Crown", ["{tags:fire}+30% to Fire Resistance"], "RARE", {
          shown: true,
        }),
      ],
      affinityCatalog,
      craftStore,
    });
    assert.ok(ws2Active !== null);
    assert.deepEqual(
      ws2Active.affinities[0]?.matchedSlots.map((s) => s.slotName),
      ["Weapon 1 Swap", "Helmet"],
    );
    assert.equal(ws2Active.affinities[0]?.matchedSlotCount, 2);

    const ws3Active = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign(["Grants Lesser Molten Affinity"], "Jewel 40415", { shown: true }),
        makeItem("Weapon 1", "Hidden WS1 Wand", ["{tags:fire}30% increased Fire Damage"], "RARE", {
          shown: false,
        }),
        makeItem(
          "Weapon 1 Set 3",
          "Active WS3 Spear",
          ["{tags:fire}50% increased Fire Damage"],
          "RARE",
          {
            shown: true,
          },
        ),
        makeItem(
          "Weapon 2 Set 3",
          "Active WS3 Buckler",
          ["{tags:fire}+25% to Fire Resistance"],
          "RARE",
          {
            shown: true,
          },
        ),
      ],
      affinityCatalog,
      craftStore,
    });
    assert.ok(ws3Active !== null);
    assert.deepEqual(
      ws3Active.affinities[0]?.matchedSlots.map((s) => s.slotName),
      ["Weapon 1 Set 3", "Weapon 2 Set 3"],
    );
    assert.equal(ws3Active.affinities[0]?.matchedSlotCount, 2);
  });

  it("flags Greater Molten Affinity + Rakiata's Flow at >=5 Fire items and avoids false positives at <5", () => {
    const rakiataGroups = [
      {
        enabled: true,
        label: "Main Skill",
        gems: [
          { enabled: true, nameSpec: "Ember Fusillade" },
          { enabled: true, nameSpec: "Rakiata's Flow", skillId: "SupportRakiatasFlowPlayer" },
        ],
      },
    ];

    const fourFireItems = [
      makePaleSovereign(["Grants Greater Molten Affinity"]),
      makeItem("Helmet", "H1", ["{tags:fire,resistance}+30% to Fire Resistance"]),
      makeItem("Gloves", "G1", ["{tags:fire,resistance}+30% to Fire Resistance"]),
      makeItem("Boots", "B1", ["{tags:fire,resistance}+30% to Fire Resistance"]),
      makeItem("Belt", "Belt1", ["{tags:fire,resistance}+30% to Fire Resistance"]),
    ];

    const auditAt4 = auditBuildAffinities({
      equippedItems: fourFireItems,
      skillGroups: rakiataGroups,
      affinityCatalog,
      craftStore,
    });
    assert.ok(auditAt4 !== null);
    assert.equal(auditAt4.affinities[0]?.unlockedThreshold, 4);
    assert.equal(auditAt4.conflicts.length, 0);

    const fiveFireItems = [
      ...fourFireItems,
      makeItem("Ring 1", "R1", ["{tags:fire,resistance}+25% to Fire Resistance"]),
    ];
    const auditAt5 = auditBuildAffinities({
      equippedItems: fiveFireItems,
      skillGroups: rakiataGroups,
      affinityCatalog,
      craftStore,
    });
    assert.ok(auditAt5 !== null);
    assert.equal(auditAt5.affinities[0]?.unlockedThreshold, 5);
    assert.equal(auditAt5.conflicts.length, 1);
    assert.equal(auditAt5.conflicts[0]?.code, "affinity_rakiata_ignore_fire_res");
    assert.equal(auditAt5.conflicts[0]?.severity, "critical");

    const findings = buildAffinityAuditFindings(auditAt5);
    assert.equal(
      findings.some(
        (f) => f.category === "affinity_conflict" && f.code === "affinity_rakiata_ignore_fire_res",
      ),
      true,
    );
  });

  it("enforces exact threshold boundaries for low_life_trigger_at_5/6 and chaos_res_scaling_at_2 under CI", () => {
    const ciProbe = { esChaosCi: { isCI: true } };
    const makeSlots = (tag: string, count: number) => {
      const names = ["Helmet", "Body Armour", "Gloves", "Boots", "Belt", "Ring 1", "Ring 2"];
      return names
        .slice(0, count)
        .map((slot, i) => makeItem(slot, `Item_${i}`, [`{tags:${tag}}+10% test mod`]));
    };

    const vitaeAt4 = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign(["Grants Moderate Vitae Affinity"]),
        ...makeSlots("life", 4),
      ],
      probe: ciProbe,
      affinityCatalog,
      craftStore,
    });
    assert.equal(
      vitaeAt4?.conflicts.some((c) => c.code === "affinity_ci_low_life_unreachable"),
      false,
    );

    const vitaeAt5 = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign(["Grants Moderate Vitae Affinity"]),
        ...makeSlots("life", 5),
      ],
      probe: ciProbe,
      affinityCatalog,
      craftStore,
    });
    assert.equal(
      vitaeAt5?.conflicts.some((c) => c.code === "affinity_ci_low_life_unreachable"),
      true,
    );

    const wastingAt5 = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign(["Grants Greater Wasting Affinity"]),
        ...makeSlots("ailment", 5),
      ],
      probe: ciProbe,
      affinityCatalog,
      craftStore,
    });
    assert.equal(
      wastingAt5?.conflicts.some((c) => c.code === "affinity_ci_low_life_unreachable"),
      false,
    );

    const wastingAt6 = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign(["Grants Greater Wasting Affinity"]),
        ...makeSlots("ailment", 6),
      ],
      probe: ciProbe,
      affinityCatalog,
      craftStore,
    });
    assert.equal(
      wastingAt6?.conflicts.some((c) => c.code === "affinity_ci_low_life_unreachable"),
      true,
    );

    const entropyAt1 = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign(["Grants Greater Entropy Affinity"]),
        ...makeSlots("chaos", 1),
      ],
      probe: ciProbe,
      affinityCatalog,
      craftStore,
    });
    assert.equal(
      entropyAt1?.conflicts.some((c) => c.code === "affinity_ci_chaos_res_dead"),
      false,
    );

    const entropyAt2 = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign(["Grants Greater Entropy Affinity"]),
        ...makeSlots("chaos", 2),
      ],
      probe: ciProbe,
      affinityCatalog,
      craftStore,
    });
    assert.equal(
      entropyAt2?.conflicts.some((c) => c.code === "affinity_ci_chaos_res_dead"),
      true,
    );
  });

  it("flags Original Sin, Primal Hunger, and Chaos Inoculation conflicts without false positives", () => {
    const equippedItems = [
      makePaleSovereign([
        "Grants Greater Glacial Affinity",
        "Grants Moderate Berserk Affinity",
        "Grants Moderate Sanguimancy Affinity",
        "Grants Lesser Entropy Affinity",
      ]),
      makeItem(
        "Ring 1",
        "Original Sin",
        [
          "{tags:chaos}100% of Elemental Damage Converted to Chaos Damage",
          "{tags:cold}+20% to Cold Resistance",
        ],
        "UNIQUE",
      ),
      makeItem("Helmet", "H", [
        "{tags:cold,life,chaos}+30% to Cold Resistance",
        "{tags:life}+60 to maximum Life",
        "{tags:chaos}+15% to Chaos Resistance",
      ]),
      makeItem("Body Armour", "BA", [
        "{tags:cold,chaos}+30% to Cold Resistance",
        "{tags:chaos}+15% to Chaos Resistance",
      ]),
      makeItem("Gloves", "G", [
        "{tags:cold,attack}10% increased Attack Speed",
        "{tags:cold}+25% to Cold Resistance",
      ]),
      makeItem("Boots", "B", [
        "{tags:cold,chaos}+30% to Cold Resistance",
        "{tags:chaos}+15% to Chaos Resistance",
      ]),
    ];

    const res = auditBuildAffinities({
      equippedItems,
      treePayload: { allocatedNodes: [37484] },
      probe: { esChaosCi: { isCI: true } },
      affinityCatalog,
      craftStore,
    });
    assert.ok(res !== null);
    const codes = new Set(res.conflicts.map((c) => c.code));
    assert.equal(codes.has("affinity_original_sin_ignore_ele_res"), true);
    assert.equal(codes.has("affinity_primal_hunger_no_rage_effect"), true);
    assert.equal(codes.has("affinity_ci_spell_life_cost"), true);
    assert.equal(
      res.conflicts.some((c) => c.affinityStatId === "explicit.stat_1867001943|4"),
      false,
    );
  });

  it("integrates affinityAudit into runDeepAudit when Pale Sovereign is equipped and omits it otherwise", async () => {
    const makeMockWorker = (withPale: boolean) =>
      createTransportWorkerAdapter({
        async start() {
          return ok(undefined);
        },
        async health() {
          return ok({ ready: true, backend: "mock" });
        },
        async close() {},
        async request(req) {
          const dispatch = (): Record<string, unknown> => {
            switch (req.method) {
              case "deep_audit_probe":
                return {
                  resists: { Fire: 75, Cold: 75, Lightning: 75, Chaos: 0 },
                  esChaosCi: { isCI: false },
                  pob2Version: "0.26.0",
                  treeVersion: "1_0",
                };
              case "eval_honest_dehydration":
                return { dpsInflationRatio: 1, ehpInflationRatio: 1 };
              case "get_engine_diagnostics":
                return { ok: true };
              case "list_items":
                return withPale
                  ? {
                      slots: [
                        { name: "Jewel 40415", selItemId: 1, shown: true },
                        { name: "Helmet", selItemId: 2, shown: true },
                      ],
                      items: [
                        {
                          id: 1,
                          name: "Pale Sovereign's Demand",
                          baseName: "Diamond",
                          rarity: "UNIQUE",
                          type: "Jewel",
                          raw: "Rarity: UNIQUE\nPale Sovereign's Demand\nDiamond\nImplicits: 0\nGrants Lesser Molten Affinity",
                        },
                        {
                          id: 2,
                          name: "Flame Crown",
                          baseName: "Greathelm",
                          rarity: "RARE",
                          type: "Helmet",
                          raw: "Rarity: RARE\nFlame Crown\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance",
                        },
                      ],
                    }
                  : { slots: [], items: [] };
              case "list_skills":
                return { groups: [], mainSocketGroup: 1 };
              case "list_config":
                return { sections: [] };
              case "get_stats":
                return { stats: { CombinedDPS: 10000, TotalEHP: 20000 } };
              case "get_tree_state":
                return { allocatedNodes: [] };
              case "red_text_probe":
                return { ok: true, unsupportedLines: [] };
              case "get_notes":
                return { text: "" };
              case "get_build_info":
                return { level: 90 };
              default:
                return {};
            }
          };
          return ok({ id: req.id, result: dispatch(), durationMs: 1 });
        },
      });

    const withoutPale = await runDeepAudit(makeMockWorker(false), {
      assetsDir: path.join(POE2_ROOT, "assets"),
    });
    assert.equal("affinityAudit" in withoutPale, false);

    const withPale = await runDeepAudit(makeMockWorker(true), {
      assetsDir: path.join(POE2_ROOT, "assets"),
    });
    assert.ok(withPale.affinityAudit !== undefined);
    assert.equal(withPale.affinityAudit.hasPaleSovereign, true);
    assert.equal(withPale.affinityAudit.affinities[0]?.matchedSlotCount, 1);
  });

  it("handles pathological adversarial space and regenerate inputs in linear time", () => {
    const startMs = Date.now();
    assert.equal(normalizeAffinityLookupText(`${" ".repeat(50_000)}(explicit)`), "");
    assert.equal(looksLikeAffinityGrantLine(`Grants Lesser ${" ".repeat(30_000)}x`), false);

    const noisyRes = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign(["Grants Lesser Vitae Affinity"]),
        makeItem("Helmet", "Adversarial Helm", [`${"regenerate ".repeat(10_000)}mana`]),
      ],
      affinityCatalog,
      craftStore,
    });
    assert.ok(noisyRes !== null);
    assert.equal(noisyRes.affinities[0]?.matchedSlotCount, 0);
    const elapsedMs = Date.now() - startMs;
    assert.ok(elapsedMs < 1_000, `Expected linear runtime (<1000ms), got ${elapsedMs}ms`);
  });

  it("handles repeated unclosed {tags: prefixes in linear time without backtracking", () => {
    const startMs = Date.now();
    const res = auditBuildAffinities({
      equippedItems: [
        makePaleSovereign(["Grants Lesser Molten Affinity"]),
        makeItem("Helmet", "Unclosed Tag Helm", [`${"{tags:".repeat(5_000)}plain text`]),
      ],
      affinityCatalog,
      craftStore,
    });
    const elapsedMs = Date.now() - startMs;
    assert.ok(res !== null);
    assert.equal(res.affinities[0]?.matchedSlotCount, 0);
    assert.ok(elapsedMs < 200, `Expected linear {tags: scan (<200ms), got ${elapsedMs}ms`);
  });

  it("flags wasted elemental penetration when tier 5 ignore-resistance affinity is unlocked", () => {
    const slots = ["Helmet", "Body Armour", "Gloves", "Boots", "Ring 1"];
    const makeLightBuild = (count: number) => [
      makePaleSovereign(["Grants Greater Fulmination Affinity"]),
      ...slots
        .slice(0, count)
        .map((slot, i) =>
          makeItem(slot, `Storm_${i}`, ["{tags:lightning,resistance}+25% to Lightning Resistance"]),
        ),
    ];
    const enemyEleResists = {
      enemyIsBoss: "Pinnacle",
      exposureEffectOnSelf: 0.5,
      hitsInvertEleResChance: 0,
      hasInversion: false,
      hasHitDamage: true,
      hasElementalDamage: true,
      elementalDamageSharePct: 100,
      elementalPenetration: 15,
      penetration: { elemental: 15, Fire: 15, Cold: 15, Lightning: 35 },
      activeExposureSources: [],
      activeCurseSources: [],
      elements: {
        Fire: {
          baseResist: 50,
          exposureMagnitude: 0,
          curseReduction: 0,
          preInversionResist: 50,
          penetration: 15,
          penetrationMin: 0,
          effectiveResist: 35,
          ignoresResistance: false,
          exposureSources: [],
          curseSources: [],
        },
        Cold: {
          baseResist: 50,
          exposureMagnitude: 0,
          curseReduction: 0,
          preInversionResist: 50,
          penetration: 15,
          penetrationMin: 0,
          effectiveResist: 35,
          ignoresResistance: false,
          exposureSources: [],
          curseSources: [],
        },
        Lightning: {
          baseResist: 50,
          exposureMagnitude: 0,
          curseReduction: 0,
          preInversionResist: 50,
          penetration: 35,
          penetrationMin: 0,
          effectiveResist: 0,
          ignoresResistance: true,
          exposureSources: [],
          curseSources: [],
        },
      },
    };

    const at4 = auditBuildAffinities({
      equippedItems: makeLightBuild(4),
      enemyEleResists,
      affinityCatalog,
      craftStore,
    });
    assert.equal(
      at4?.conflicts.some((c) => c.code === "affinity_penetration_wasted_ignore_lightning_res"),
      false,
    );

    const at5 = auditBuildAffinities({
      equippedItems: makeLightBuild(5),
      enemyEleResists,
      affinityCatalog,
      craftStore,
    });
    const penAlert = at5?.conflicts.find(
      (c) => c.code === "affinity_penetration_wasted_ignore_lightning_res",
    );
    assert.ok(penAlert !== undefined);
    assert.equal(penAlert.severity, "warning");
    assert.ok(penAlert.message.includes("35%"));
  });

  it("promotes unsettled core affinity tiers to [CORE] red-text gate and self-retires when engine settles them", () => {
    const slots = ["Helmet", "Body Armour", "Gloves", "Boots", "Amulet", "Ring 1", "Ring 2"];
    const equippedItemDetails = [
      makePaleSovereign(["Grants Greater Fulmination Affinity"]),
      ...slots.map((slot, i) =>
        makeItem(slot, `Storm_${i}`, ["{tags:lightning,resistance}+20% to Lightning Resistance"]),
      ),
    ];
    const assetsDir = path.join(POE2_ROOT, "assets");

    // 1. PoB2 v0.26.0 (engineHasAffinities: false) -> unsettled core tiers promoted to [CORE], raw line deduplicated
    const v026 = triageRedTextWithCookbook(
      {
        items: [
          {
            slot: "Jewel 40415",
            itemId: 1,
            itemName: "Pale Sovereign's Demand",
            rarity: "UNIQUE",
            isJewel: true,
            isFlaskOrCharm: false,
            inWeaponSetActive: true,
            line: "Grants Greater Fulmination Affinity",
            extraFragment: "Grants Greater Fulmination Affinity",
            parseFailure: "extra",
          },
        ],
        affinityEngineStatus: [
          {
            slot: "Jewel 40415",
            itemName: "Pale Sovereign's Demand",
            affinityKey: "greater fulmination affinity",
            line: "Grants Greater Fulmination Affinity",
            engineHasAffinities: false,
            engineTagCount: 0,
            thresholds: [],
          },
        ],
      },
      { equippedItemDetails, assetsDir, lang: "zh-CN" },
    );
    assert.equal(v026.audit.gate.required, true);
    assert.equal(v026.audit.coreSuspects.length, 1);
    assert.ok(v026.audit.coreSuspects[0]?.line.includes("Hits Ignore enemy Lightning Resistance"));
    assert.ok(v026.audit.coreSuspects[0]?.line.includes("NEEDS-IN-GAME-CHECK"));
    assert.ok(v026.audit.coreSuspects[0]?.impactSummary.includes("闪电/元素穿透归零"));
    assert.equal(v026.audit.impactful.length, 0);

    // 2. PoB2 v0.27.0 with {tags:...}: tiers 1-5 & 7 settled natively, ONLY tier 6 stays [CORE]
    const v027Tagged = triageRedTextWithCookbook(
      {
        items: [],
        affinityEngineStatus: [
          {
            slot: "Jewel 40415",
            itemName: "Pale Sovereign's Demand",
            affinityKey: "greater fulmination affinity",
            line: "Grants Greater Fulmination Affinity",
            engineHasAffinities: true,
            engineTag: "lightning",
            engineTagCount: 7,
            thresholds: [
              {
                minItems: 1,
                parsed: true,
                engineActive: true,
                line: "+20% to Lightning Resistance",
              },
              {
                minItems: 2,
                parsed: true,
                engineActive: true,
                line: "33% reduced effect of Shock on you",
              },
              {
                minItems: 3,
                parsed: true,
                engineActive: true,
                line: "+1% to Maximum Lightning Resistance",
              },
              {
                minItems: 4,
                parsed: true,
                engineActive: true,
                line: "Gain 10% of Damage as Extra Lightning Damage",
              },
              {
                minItems: 5,
                parsed: true,
                engineActive: true,
                line: "Hits Ignore enemy Lightning Resistance",
              },
              {
                minItems: 6,
                parsed: false,
                engineActive: false,
                line: "Lightning Damage is Lucky against Electrocuted targets",
              },
              {
                minItems: 7,
                parsed: true,
                engineActive: true,
                line: "+1 to Level of all Lightning Skills",
              },
            ],
          },
        ],
      },
      { equippedItemDetails, assetsDir, lang: "zh-CN" },
    );
    assert.equal(v027Tagged.audit.gate.required, true);
    assert.equal(v027Tagged.audit.coreSuspects.length, 1);
    assert.ok(v027Tagged.audit.coreSuspects[0]?.line.includes("[6/7]"));
    assert.equal(v027Tagged.audit.coreSuspects[0]?.line.includes("[5/7]"), false);
    assert.equal(v027Tagged.audit.coreSuspects[0]?.line.includes("[7/7]"), false);

    // 3. Full native settlement (all 7/7 engineActive: true) -> 100% self-retired, gate CLEAR
    const fullySettled = triageRedTextWithCookbook(
      {
        items: [],
        affinityEngineStatus: [
          {
            slot: "Jewel 40415",
            itemName: "Pale Sovereign's Demand",
            affinityKey: "greater fulmination affinity",
            line: "Grants Greater Fulmination Affinity",
            engineHasAffinities: true,
            engineTag: "lightning",
            engineTagCount: 7,
            thresholds: [1, 2, 3, 4, 5, 6, 7].map((n) => ({
              minItems: n,
              parsed: true,
              engineActive: true,
              line: `tier ${n}`,
            })),
          },
        ],
      },
      { equippedItemDetails, assetsDir, lang: "zh-CN" },
    );
    assert.equal(fullySettled.audit.gate.required, false);
    assert.equal(fullySettled.audit.coreSuspects.length, 0);

    // 4. PoB2 v0.27.0 with untagged WeGame items (engineTagCount: 0) -> flags unsettled core tiers with {tags:...} diagnosis
    const v027Untagged = triageRedTextWithCookbook(
      {
        items: [],
        affinityEngineStatus: [
          {
            slot: "Jewel 40415",
            itemName: "Pale Sovereign's Demand",
            affinityKey: "greater fulmination affinity",
            line: "Grants Greater Fulmination Affinity",
            engineHasAffinities: true,
            engineTag: "lightning",
            engineTagCount: 0,
            thresholds: [1, 2, 3, 4, 5, 6, 7].map((n) => ({
              minItems: n,
              parsed: n !== 6,
              engineActive: false,
              line: `tier ${n}`,
            })),
          },
        ],
      },
      { equippedItemDetails, assetsDir, lang: "zh-CN" },
    );
    assert.equal(v027Untagged.audit.gate.required, true);
    assert.equal(v027Untagged.audit.coreSuspects.length, 1);
    assert.ok(v027Untagged.audit.coreSuspects[0]?.impactSummary.includes("{tags:...}"));
  });
});
