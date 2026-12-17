// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  buildSquireAuditFindings,
  buildSummary,
  createTransportWorkerAdapter,
  inspectEquippedItems,
  inspectSkillGroups,
  inspectSquireSummary,
  runDeepAudit,
} from "@pob4agents/analyzer";
import {
  AppError,
  ok,
  SQUIRE_ASCENDANCY_NODE_ID,
  SQUIRE_HIDDEN_OFFHAND_STAT,
} from "@pob4agents/core";
import { SquireSummarySchema } from "@pob4agents/schema";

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

describe("analyzer/squire inspection and audit", () => {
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

  it("extracts 6-slot Squire gear from squireItemSets, matches active variant, and flags Shield offhand", () => {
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
                skillId: "SupportRageThreePlayer",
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
    // Disabled Tree:52006 anchor is hidden when enabled Summon Squire group exists.
    assert.equal(summary.skillGroups.length, 1);
    assert.deepEqual(
      summary.skillGroups[0]?.activeSkills.map((g) => g.name),
      ["Rapid Assault", "Intimidate"],
    );
    assert.deepEqual(
      summary.skillGroups[0]?.supports.map((g) => g.name),
      ["Rage III"],
    );
    assert.equal(summary.defensiveOffhandRisk?.detected, true);
    assert.equal(summary.defensiveOffhandRisk?.kind, "shield");
    assert.equal(summary.defensiveOffhandRisk?.hiddenStat, SQUIRE_HIDDEN_OFFHAND_STAT);

    const findings = buildSquireAuditFindings(summary);
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.category, "squire_defensive_offhand_ai_loop");
  });

  it("falls back to item.usedIn and reports unavailable_from_source for WeGame without [Squire] ItemSet", () => {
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
    assert.ok(usedInSummary !== undefined);
    assert.equal(usedInSummary.equippedSlotCount, 1);
    // Bare "Parried" mod text must NOT trigger defensive offhand risk.
    assert.equal(usedInSummary.defensiveOffhandRisk, undefined);

    const wegameSummary = inspectSquireSummary({
      treePayload: { allocatedNodes: [SQUIRE_ASCENDANCY_NODE_ID] },
      itemsPayload: { activeItemSetId: 1, itemSets: [{ id: 1, title: "Default" }], items: [] },
      notesText: "WeGame PoE2 CN Import\nWarnings: ...",
    });
    assert.ok(wegameSummary !== undefined);
    assert.equal(wegameSummary.equipmentStatus, "unavailable_from_source");
    assert.match(wegameSummary.equipmentSourceHint ?? "", /WeGame/);
    const findings = buildSquireAuditFindings(wegameSummary);
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.category, "squire_equipment_unavailable");
  });

  it("supports inspectEquippedItems({ squire: true }) with --slot/--include-raw and rejects Ring 1", async () => {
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
      list_skills: () => ({ groups: [] }),
      get_tree_state: () => ({ allocatedNodes: [SQUIRE_ASCENDANCY_NODE_ID] }),
      get_notes: () => ({ text: "" }),
      get_build_info: () => ({
        level: 92,
        classId: 3,
        className: "Duelist",
        ascendClassName: "Knight",
        treeVersion: "1_0",
      }),
    });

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
    assert.equal(sqRes.squire?.slots.length, 1);
    assert.equal(sqRes.squire?.defensiveOffhandRisk?.kind, "parry");
    assert.match(sqRes.raw ?? "", /Grants Skill: Off-Hand Parry/);

    // Default inspectEquippedItems keeps player slots pure and attaches squire.
    const defaultRes = await inspectEquippedItems(worker, {});
    assert.deepEqual(
      defaultRes.slots.map((s) => s.name),
      ["Weapon 1"],
    );
    assert.equal(defaultRes.squire?.equippedSlotCount, 2);
  });

  it("keeps summary, skills, and deep_audit 0-drift on non-Squire builds", async () => {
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
  });
});
