// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  buildSummary,
  createTransportWorkerAdapter,
  evaluateSetSwitch,
  inspectBuildSets,
  inspectEquippedItems,
  inspectSkillGroups,
  runBridgeLoadWithFixups,
  runDeepAudit,
} from "@pob4agents/analyzer";
import { AppError, ok, xmlToShareCode } from "@pob4agents/core";
import { SQUIRE_ASCENDANCY_NODE_ID } from "@pob4agents/game-data";
import { SquireSummarySchema } from "@pob4agents/schema";
import { buildSquireAuditFindings, inspectSquireSummary } from "../src/squire.js";
import { inspectSquireSummaryForWorker } from "../src/squire_worker.js";

const HIDDEN_STAT = "does_not_use_item_granted_skills_except_block_parry";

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

describe("analyzer/squire inspection, set guards, and audit", () => {
  it("returns undefined for non-Squire builds (zero drift)", () => {
    const res = inspectSquireSummary({
      treePayload: { allocatedNodes: [100, 200, 300] },
      itemsPayload: {
        activeItemSetId: 1,
        itemSets: [{ id: 1, title: "Default" }],
        items: [{ id: 1, name: "Warmonger Bow", type: "Bow" }],
      },
      skillsPayload: {
        groups: [
          {
            index: 1,
            enabled: true,
            gems: [{ nameSpec: "Lightning Arrow", level: 20, quality: 20, isSupport: false }],
          },
        ],
      },
    });
    assert.equal(res, undefined);
  });

  it("extracts 6-slot Squire gear from squireItemSets, matches active variant, and flags Shield/Buckler without raw", () => {
    const summary = inspectSquireSummary({
      treePayload: { allocatedNodes: [39383, 15395, SQUIRE_ASCENDANCY_NODE_ID] },
      itemsPayload: {
        activeItemSetId: 2,
        itemSets: [
          { id: 1, title: "Leveling" },
          { id: 2, title: "Endgame" },
          { id: 3, title: "[Squire] Leveling" },
          { id: 4, title: "[Squire] Endgame" },
        ],
        squireItemSets: [
          {
            id: 3,
            title: "[Squire] Leveling",
            slots: [{ name: "Weapon 1", selItemId: 10 }],
          },
          {
            id: 4,
            title: "[Squire] Endgame",
            slots: [
              { name: "Weapon 1", selItemId: 20 },
              { name: "Weapon 2", selItemId: 21 },
              { name: "Helmet", selItemId: 22 },
              { name: "Body Armour", selItemId: 23 },
              { name: "Gloves", selItemId: 24 },
              { name: "Boots", selItemId: 25 },
            ],
          },
        ],
        items: [
          { id: 10, name: "Leveling Sword", type: "One Hand Sword" },
          { id: 20, name: "Endgame Sword", type: "One Hand Sword", baseName: "Broadsword" },
          { id: 21, name: "Iron Bulwark", type: "Shield", baseName: "Braced Tower Shield" },
          { id: 22, name: "Squire Helm", type: "Helmet", baseName: "Soldier Greathelm" },
          { id: 23, name: "Squire Chest", type: "Body Armour", baseName: "Maraketh Cuirass" },
          { id: 24, name: "Squire Gloves", type: "Gloves", baseName: "Baroque Gloves" },
          { id: 25, name: "Squire Boots", type: "Boots", baseName: "Cinched Boots" },
        ],
      },
      skillsPayload: {
        groups: [
          {
            index: 1,
            enabled: false,
            source: `Tree:${SQUIRE_ASCENDANCY_NODE_ID}`,
            gems: [
              { skillId: "SquireCompanionPlayer", nameSpec: "Summon Squire", level: 1, quality: 0 },
            ],
          },
          {
            index: 2,
            enabled: true,
            gems: [
              {
                skillId: "SquireCompanionPlayer",
                nameSpec: "Summon Squire",
                level: 20,
                quality: 0,
              },
              {
                skillId: "RapidAssaultPlayer",
                nameSpec: "Rapid Assault",
                level: 20,
                quality: 20,
                isSupport: false,
              },
              {
                skillId: "IntimidatePlayer",
                nameSpec: "Intimidate",
                level: 20,
                quality: 0,
                isSupport: false,
              },
              {
                skillId: "SupportRagePlayerThree",
                nameSpec: "Rage III",
                level: 1,
                quality: 0,
                isSupport: true,
              },
            ],
          },
        ],
      },
    });

    assert.ok(summary !== undefined);
    assert.equal(SquireSummarySchema.safeParse(summary).success, true);
    assert.equal(summary.simulationPhase, "phase1_import_only");
    assert.equal(summary.itemSetId, 4);
    assert.equal(summary.itemSetTitle, "[Squire] Endgame");
    assert.equal(summary.equipmentStatus, "equipped");
    assert.equal(summary.equippedSlotCount, 6);
    assert.deepEqual(summary.missingSlots, []);
    assert.equal(summary.skillGroups.length, 1);
    assert.deepEqual(
      summary.skillGroups[0]?.activeSkills.map((g) => g.name),
      ["Rapid Assault", "Intimidate"],
    );
    assert.equal(summary.defensiveOffhandRisk?.kind, "shield");
    assert.equal(summary.defensiveOffhandRisk?.hiddenStat, HIDDEN_STAT);

    // Buckler without raw text also flags parry risk cleanly.
    const bucklerSummary = inspectSquireSummary({
      itemsPayload: {
        activeItemSetId: 1,
        itemSets: [
          { id: 1, title: "Default" },
          { id: 2, title: "[Squire] Equipment" },
        ],
        squireItemSets: [
          { id: 2, title: "[Squire] Equipment", slots: [{ name: "Weapon 2", selItemId: 30 }] },
        ],
        items: [{ id: 30, name: "Swift Buckler", type: "Buckler", baseName: "Leather Buckler" }],
      },
    });
    assert.equal(bucklerSummary?.defensiveOffhandRisk?.kind, "parry");
    assert.equal(bucklerSummary?.defensiveOffhandRisk?.slot, "Weapon 2");

    const findings = buildSquireAuditFindings(summary);
    assert.equal(findings.length, 2);
    assert.equal(findings[0]?.category, "squire_defensive_offhand_ai_loop");
    assert.equal(findings[1]?.category, "squire_player_dps_guardrail");

    // Cross-variant guard: active "Endgame" must not fall back to "[Squire] Leveling".
    const mismatchedVariant = inspectSquireSummary({
      treePayload: { allocatedNodes: [SQUIRE_ASCENDANCY_NODE_ID] },
      itemsPayload: {
        activeItemSetId: 1,
        itemSets: [
          { id: 1, title: "Endgame" },
          { id: 2, title: "[Squire] Leveling" },
        ],
        squireItemSets: [
          { id: 2, title: "[Squire] Leveling", slots: [{ name: "Weapon 1", selItemId: 40 }] },
        ],
        items: [{ id: 40, name: "Leveling Sword", type: "One Hand Sword" }],
      },
    });
    assert.equal(mismatchedVariant?.equipmentStatus, "unavailable_from_source");
    assert.equal(mismatchedVariant?.equippedSlotCount, 0);
  });

  it("falls back to item.usedIn and save_xml, and fetches Weapon 1 item_raw for 2H Parry when Weapon 2 is empty", async () => {
    const usedInSummary = inspectSquireSummary({
      itemsPayload: {
        activeItemSetId: 1,
        itemSets: [
          { id: 1, title: "Default" },
          { id: 2, title: "[Squire] Equipment" },
        ],
        items: [
          {
            id: 50,
            name: "Safe Offhand Blade",
            type: "One Hand Sword",
            baseName: "Broadsword",
            raw: "Rarity: RARE\nSafe Offhand Blade\nBroadsword\nParried enemies take 10% increased Damage",
            usedIn: { otherSet: true, slot: "Weapon 2", setId: 2, setTitle: "[Squire] Equipment" },
          },
        ],
      },
    });
    assert.equal(usedInSummary?.defensiveOffhandRisk, undefined);

    // P1-2 + P2-5: save_xml fallback + Weapon 1 item_raw fetch for 2H Sword Parry when Weapon 2 is empty.
    const xmlWith2HSword = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Tree activeSpec="1"><Spec nodes="${SQUIRE_ASCENDANCY_NODE_ID}"/></Tree>
  <Items activeItemSet="1">
    <ItemSet id="1" title="Default"/>
    <ItemSet id="2" title="[Squire] Equipment"><Slot name="Weapon 1" itemId="77"/></ItemSet>
  </Items>
</PathOfBuilding2>`;
    let fetchedItemId = 0;
    const worker = makeMockWorker({
      save_xml: () => ({ xml: xmlWith2HSword }),
      item_raw: (p) => {
        fetchedItemId = typeof p.id === "number" ? p.id : 0;
        return {
          raw: "Rarity: RARE\nKnight Greatsword\nIron Greatsword\nImplicits: 1\nGrants Skill: Parry",
        };
      },
    });
    const resolved = await inspectSquireSummaryForWorker(worker, {
      treePayload: { allocatedNodes: [SQUIRE_ASCENDANCY_NODE_ID] },
      itemsPayload: {
        activeItemSetId: 1,
        itemSets: [
          { id: 1, title: "Default" },
          { id: 2, title: "[Squire] Equipment" },
        ],
        items: [
          {
            id: 77,
            name: "Knight Greatsword",
            type: "Two Hand Sword",
            baseName: "Iron Greatsword",
          },
        ],
      },
    });
    assert.equal(fetchedItemId, 77);
    assert.equal(resolved?.equipmentStatus, "equipped");
    assert.equal(resolved?.defensiveOffhandRisk?.slot, "Weapon 1");
    assert.equal(resolved?.defensiveOffhandRisk?.kind, "parry");

    // WeGame unavailable_from_source hint.
    const wegameSummary = inspectSquireSummary({
      treePayload: { allocatedNodes: [SQUIRE_ASCENDANCY_NODE_ID] },
      itemsPayload: { activeItemSetId: 1, itemSets: [{ id: 1, title: "Default" }], items: [] },
      notesText: "WeGame PoE2 CN Import\nWarnings: ...",
    });
    assert.equal(wegameSummary?.equipmentStatus, "unavailable_from_source");
    assert.match(wegameSummary?.equipmentSourceHint ?? "", /WeGame/);
  });

  it("hides [Squire] ItemSets from player sets/items and blocks evaluateSetSwitch targeting [Squire]", async () => {
    const worker = makeMockWorker({
      list_items: () => ({
        activeItemSetId: 1,
        itemSets: [
          { id: 1, title: "Default" },
          { id: 2, title: "[Squire] Equipment" },
        ],
        squireItemSets: [
          {
            id: 2,
            title: "[Squire] Equipment",
            slots: [
              { name: "Weapon 1", selItemId: 101 },
              { name: "Weapon 2", selItemId: 102 },
            ],
          },
        ],
        slots: [{ name: "Weapon 1", selItemId: 1, shown: true }],
        items: [
          { id: 1, name: "Player Sword", type: "One Hand Sword" },
          { id: 101, name: "Squire Mainhand", type: "One Hand Sword" },
          { id: 102, name: "Squire Parry Blade", type: "One Hand Sword" },
        ],
      }),
      item_raw: (p) =>
        p.id === 102
          ? { raw: "Rarity: RARE\nSquire Parry Blade\nRunic Sword\nGrants Skill: Off-Hand Parry" }
          : { raw: "Rarity: RARE\nSquire Mainhand\nBroadsword" },
      list_skills: () => ({
        mainSocketGroup: 1,
        groups: [
          {
            index: 1,
            enabled: true,
            gems: [{ skillId: "LeapSlamPlayer", nameSpec: "Leap Slam", level: 20, quality: 0 }],
          },
          {
            index: 2,
            enabled: true,
            gems: [
              {
                skillId: "SquireCompanionPlayer",
                nameSpec: "Summon Squire",
                level: 20,
                quality: 0,
              },
              {
                skillId: "RapidAssaultPlayer",
                nameSpec: "Rapid Assault",
                level: 20,
                quality: 20,
                isSupport: false,
              },
            ],
          },
        ],
      }),
      get_tree_state: () => ({ allocatedNodes: [SQUIRE_ASCENDANCY_NODE_ID], overrides: {} }),
      get_notes: () => ({ text: "" }),
      get_build_info: () => ({
        level: 92,
        classId: 3,
        className: "Duelist",
        ascendClassName: "Knight",
        treeVersion: "1_0",
      }),
      get_stats: () => ({ CombinedDPS: 5000, TotalEHP: 15000, Life: 3000, Spirit: 100 }),
      get_engine_diagnostics: () => ({ warnings: [], droppedItems: [] }),
      get_weapon_set_state: () => ({ skillWeaponSets: [] }),
      list_config: () => ({ inputs: {}, vars: {}, sections: [] }),
      deep_audit_probe: () => ({ pob2Version: "0.26.0", treeVersion: "1_0", dehydration: {} }),
      probe_unsupported_mods: () => ({ items: [], tree: [], skills: [], config: [] }),
    });

    // P1-1: inspectBuildSets filters [Squire] ItemSet out of player itemSets.
    const setsRes = await inspectBuildSets(worker);
    assert.deepEqual(
      setsRes.itemSets.map((s) => s.title),
      ["Default"],
    );

    // P1-1: evaluateSetSwitch explicitly rejects activating a [Squire] ItemSet as player gear.
    await assert.rejects(
      () => evaluateSetSwitch(worker, { itemSetId: 2 }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.message.includes("[Squire]"),
    );

    await assert.rejects(
      () => inspectEquippedItems(worker, { squire: true, slot: "Ring 1" }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-SLOT",
    );

    const sqRes = await inspectEquippedItems(worker, {
      squire: true,
      slot: "Weapon 2",
      includeRaw: true,
    });
    assert.equal(sqRes.slot, "Weapon 2");
    assert.equal(sqRes.squire?.defensiveOffhandRisk?.kind, "parry");
    assert.deepEqual(
      sqRes.itemSets.map((s) => s.title),
      ["Default"],
    );

    // Default inspectEquippedItems, buildSummary, inspectSkillGroups, runDeepAudit all populate squire cleanly.
    const defaultItems = await inspectEquippedItems(worker, {});
    assert.deepEqual(
      defaultItems.itemSets.map((s) => s.title),
      ["Default"],
    );
    assert.equal(defaultItems.squire?.equippedSlotCount, 2);

    const summary = await buildSummary(worker);
    assert.equal(summary.squire?.equippedSlotCount, 2);
    const skills = await inspectSkillGroups(worker);
    assert.equal(skills.squire?.skillGroups.length, 1);
    const audit = await runDeepAudit(worker, { notesText: "" });
    assert.equal(audit.squire?.equippedSlotCount, 2);
    assert.ok(audit.findings.some((f) => f.category === "squire_defensive_offhand_ai_loop"));

    // runBridgeLoadWithFixups populates loadExtras.squire for Knight builds.
    const knightXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Duelist" ascendClassName="Knight"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="${SQUIRE_ASCENDANCY_NODE_ID}"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true"><Gem skillId="SquireCompanionPlayer" nameSpec="Summon Squire"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1" title="Default"/><ItemSet id="2" title="[Squire] Equipment"><Slot name="Weapon 1" itemId="101"/></ItemSet></Items>
</PathOfBuilding2>`;
    const loadRes = await runBridgeLoadWithFixups(
      {
        call: (m, p) => worker.call(m, p),
        getCaps: () => ({}),
        recordLoadedBuild: () => {},
      },
      xmlToShareCode(knightXml),
      knightXml,
    );
    assert.equal(SquireSummarySchema.safeParse(loadRes.loadExtras.squire).success, true);
  });

  it("keeps summary, skills, load_fixups, and deep_audit 0-drift on non-Squire builds", async () => {
    const worker = makeMockWorker({
      get_build_info: () => ({
        level: 90,
        classId: 2,
        className: "Ranger",
        ascendClassName: "Deadeye",
        treeVersion: "1_0",
      }),
      get_stats: () => ({ CombinedDPS: 10000, TotalEHP: 20000, Life: 3000, Spirit: 100 }),
      get_engine_diagnostics: () => ({ warnings: [], droppedItems: [] }),
      get_weapon_set_state: () => ({ skillWeaponSets: [] }),
      list_skills: () => ({
        mainSocketGroup: 1,
        groups: [
          {
            index: 1,
            enabled: true,
            gems: [{ nameSpec: "Lightning Arrow", level: 20, quality: 0 }],
          },
        ],
      }),
      list_items: () => ({
        activeItemSetId: 1,
        itemSets: [{ id: 1, title: "Default" }],
        slots: [],
        items: [],
      }),
      get_tree_state: () => ({ allocatedNodes: [1, 2, 3], overrides: {} }),
      list_config: () => ({ inputs: {}, vars: {}, sections: [] }),
      get_notes: () => ({ text: "" }),
      deep_audit_probe: () => ({ pob2Version: "0.26.0", treeVersion: "1_0", dehydration: {} }),
      probe_unsupported_mods: () => ({ items: [], tree: [], skills: [], config: [] }),
    });

    const summary = await buildSummary(worker);
    assert.equal(summary.squire, undefined);
    const skills = await inspectSkillGroups(worker);
    assert.equal(skills.squire, undefined);
    const audit = await runDeepAudit(worker, { notesText: "" });
    assert.equal(audit.squire, undefined);

    const nonSqXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Ranger" ascendClassName="Deadeye"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="1,2,3"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items>
</PathOfBuilding2>`;
    const loadRes = await runBridgeLoadWithFixups(
      {
        call: (m, p) => worker.call(m, p),
        getCaps: () => ({}),
        recordLoadedBuild: () => {},
      },
      xmlToShareCode(nonSqXml),
      nonSqXml,
    );
    assert.equal(loadRes.loadExtras.squire, undefined);
  });
});
