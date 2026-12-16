// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadAffinityCatalogFromDir } from "@pob4agents/importers";
import {
  auditBuildAffinities,
  buildAffinityAuditFindings,
  loadCraftEngineFromDir,
} from "../src/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(THIS_DIR, "..", "..", "..", "..");
const ASSETS_DATA_DIR = path.join(POE2_ROOT, "assets", "data");

const affinityCatalog = loadAffinityCatalogFromDir(ASSETS_DATA_DIR);
const craftStore = loadCraftEngineFromDir(ASSETS_DATA_DIR).store;

function makeItem(slotName: string, itemName: string, lines: readonly string[], rarity = "RARE") {
  return {
    slotName,
    itemName,
    baseName: itemName,
    rarity,
    type: slotName,
    rawText: [`Rarity: ${rarity}`, itemName, "Implicits: 0", ...lines].join("\n"),
  };
}

function makePaleSovereign(lines: readonly string[], slotName = "Jewel 40415") {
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
      // Single Ring with 3 Fire mods -> must count as +1 only
      makeItem("Ring 1", "Inferno Ring", [
        "{tags:fire,resistance}+35% to Fire Resistance",
        "{tags:fire,damage}Adds 10 to 20 Fire Damage to Attacks",
        "{tags:fire,damage}25% increased Fire Damage",
      ]),
      // Helmet matched via ModsView / pattern without explicit {tags:...}
      makeItem("Helmet", "Flame Crown", ["+32% to Fire Resistance"]),
      makeItem("Gloves", "Ember Grips", ["{tags:fire}+22% to Fire Resistance"]),
      // Excluded slots that must NOT contribute to Fire count:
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
    // Lesser Entropy (3/3 Phys taken as Chaos) is a CI synergy and must NOT trigger a dead-stat conflict
    assert.equal(
      res.conflicts.some((c) => c.affinityStatId === "explicit.stat_1867001943|4"),
      false,
    );
  });
});
