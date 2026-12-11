// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createInMemorySlotHistory,
  createTransportWorkerAdapter,
  evaluateSetSwitch,
  inspectAllocatedTree,
  inspectBuildSets,
  inspectEquippedItems,
  inspectSkillGroups,
  resolveActiveSkillDetails,
} from "@pob4agents/analyzer";
import { AppError, type BridgeTransport, err, isRecord, ok } from "@pob4agents/core";
import {
  ActiveSkillDetailSchema,
  AllocatedTreeNotableEntrySchema,
  BuildSetsSummarySchema,
  SetSwitchOutputSchema,
} from "@pob4agents/schema";
import { createStatefulMockBridge } from "./mock_bridge.js";

const SAMPLE_TREE_LUA = `return {
  nodes = {
    [1001] = {
      name = "Gemling Start",
      ascendancyName = "Gemling Legionnaire",
      isAscendancyStart = true,
      stats = {},
    },
    [34882] = {
      name = "Skill Gem Quality",
      ascendancyName = "Gemling Legionnaire",
      stats = { "+2% to Quality of all Skills" },
    },
    [14429] = {
      name = "Advanced Thaumaturgy",
      ascendancyName = "Gemling Legionnaire",
      isNotable = true,
      stats = { "Gem Quality grants Socketed Skills an additional effect" },
    },
    [1004] = {
      name = "Chaos Inoculation",
      isKeystone = true,
      stats = { "Maximum Life becomes 1", "Immune to Chaos Damage" },
    },
    [20686] = {
      name = "Paragon",
      isNotable = true,
      stats = { "+5% to Quality of all Skills", "+5 to all Attributes" },
    },
    [1006] = {
      name = "Small Passive",
      stats = { "+10 to Dexterity" },
    },
  },
}`;

const SAMPLE_GEMS_LUA = `return {
  ["Metadata/Items/Gems/SkillGemSpark"] = {
    name = "Spark",
    grantedEffectId = "SparkPlayer",
    gemType = "Spell",
    naturalMaxLevel = 20,
    tags = { grants_active_skill = true, lightning = true, projectile = true },
  },
  ["Metadata/Items/Gems/SupportGemArcaneTempo"] = {
    name = "Arcane Tempo",
    grantedEffectId = "SupportArcaneTempoPlayer",
    gemType = "Support",
    naturalMaxLevel = 20,
    tags = { support = true },
  },
}`;

const SAMPLE_SKILLS_LUA = `local skills = ...
skills["SparkPlayer"] = {
  name = "Spark",
  baseTypeName = "Spark",
  description = "Launch a spray of sparking Projectiles that travel erratically along the ground.",
  skillTypes = { [SkillType.Spell] = true, [SkillType.Projectile] = true, [SkillType.Lightning] = true },
  castTime = 0.7,
  qualityStats = {
    { "base_projectile_speed_+%", 1.5, { } },
  },
  altQualityStats = {
    { "base_number_of_projectiles", 0.2, { } },
  },
  levels = {
    [1] = { critChance = 9, levelRequirement = 0, cost = { Mana = 5, }, },
    [20] = { critChance = 9, levelRequirement = 90, cost = { Mana = 56, }, },
  },
}
skills["SupportArcaneTempoPlayer"] = {
  name = "Arcane Tempo",
  support = true,
  description = "Supported Skills have faster Cast Speed.",
  qualityStats = {},
  levels = { [1] = { levelRequirement = 1 }, },
}`;

interface MultiSetMockState {
  activeItemSetId: number | null;
  activeSkillSetId: number;
  activeSpec: number;
  activeConfigSetId: number;
  codeSeq: number;
  failOnMethod?: string | undefined;
  failRestoreOnMethod?: string | undefined;
  emptyExportCode?: boolean | undefined;
  driftAfterRestore?: "recoverable" | "persistent" | undefined;
  driftedActive?: boolean | undefined;
  failStatsAfterRestore?: boolean | undefined;
  restoreCompleted?: boolean | undefined;
  switchCalls: Array<{ readonly method: string; readonly value: unknown }>;
}

function computeMultiSetStats(state: MultiSetMockState): Record<string, number> {
  const itemMult = state.activeItemSetId === 2 ? 1.3 : 1.0;
  const skillMult = state.activeSkillSetId === 2 ? 1.15 : 1.0;
  const specMult = state.activeSpec === 2 ? 1.1 : 1.0;
  const cfgMult = state.activeConfigSetId === 2 ? 1.2 : 1.0;
  const driftOffset = state.driftedActive === true ? -7500 : 0;
  const totalMult = itemMult * skillMult * specMult * cfgMult;
  return {
    CombinedDPS: Math.round(100_000 * totalMult) + driftOffset,
    TotalDPS: Math.round(100_000 * totalMult) + driftOffset,
    TotalEHP: Math.round(20_000 * (state.activeItemSetId === 2 ? 0.9 : 1.0)),
    Life: 2400,
    EnergyShield: 1200,
    Spirit: 160,
    FireResist: 75,
    ColdResist: 75,
    LightningResist: 75,
    ChaosResist: 40,
    PhysicalMaximumHitTaken: 10_000,
    FireMaximumHitTaken: 25_000,
    ColdMaximumHitTaken: 25_000,
    LightningMaximumHitTaken: 25_000,
    ChaosMaximumHitTaken: 15_000,
  };
}

function handleMultiSetRequest(
  state: MultiSetMockState,
  method: string,
  p: Readonly<Record<string, unknown>>,
): Record<string, unknown> | null {
  switch (method) {
    case "get_stats":
      return { stats: computeMultiSetStats(state) };
    case "list_items":
      return {
        activeItemSetId: state.activeItemSetId,
        itemSets: [
          { id: 1, title: "Mapping" },
          { id: 2, title: "Pinnacle Boss" },
        ],
        slots: [{ name: "Weapon 1", selItemId: 1, shown: true }],
        items: [{ id: 1, name: "Storm Bow", baseName: "Warmonger Bow" }],
      };
    case "list_skills":
      return {
        mainSocketGroup: 1,
        activeSkillSetId: state.activeSkillSetId,
        skillSets: [
          { id: 1, title: "Clear" },
          { id: 2, title: "Single Target" },
        ],
        groups: [
          {
            label: "Main Spark",
            enabled: true,
            gems: [
              {
                name: "Spark",
                nameSpec: "Spark",
                skillId: "SparkPlayer",
                gemId: "Metadata/Items/Gems/SkillGemSpark",
                level: 20,
                quality: 20,
                enabled: true,
                support: false,
              },
              {
                name: "Arcane Tempo",
                nameSpec: "Arcane Tempo",
                skillId: "SupportArcaneTempoPlayer",
                level: 20,
                quality: 20,
                enabled: true,
                support: true,
              },
            ],
          },
        ],
      };
    case "set_skill_set": {
      const nextId = Number(p.id);
      state.activeSkillSetId = nextId;
      state.switchCalls.push({ method: "set_skill_set", value: nextId });
      return { ok: true };
    }
    case "list_specs":
      return {
        activeSpec: state.activeSpec,
        specs: [
          {
            index: 1,
            title: "Endgame Tree",
            treeVersion: "0_5",
            className: "Mercenary",
            ascendClassName: "Gemling Legionnaire",
            points: 110,
            active: state.activeSpec === 1,
          },
          {
            index: 2,
            title: "Boss Crit Tree",
            treeVersion: "0_5",
            className: "Mercenary",
            ascendClassName: "Gemling Legionnaire",
            points: 112,
            active: state.activeSpec === 2,
          },
        ],
      };
    case "set_active_spec": {
      const nextIdx = Number(p.index);
      state.activeSpec = nextIdx;
      state.switchCalls.push({ method: "set_active_spec", value: nextIdx });
      return { activeSpec: nextIdx };
    }
    case "list_config":
      return {
        activeConfigSetId: state.activeConfigSetId,
        configSets: [
          { id: 1, title: "Mapping Config" },
          { id: 2, title: "Pinnacle Config" },
        ],
        inputs: { enemyIsBoss: state.activeConfigSetId === 2 ? "Pinnacle" : "None" },
        sections: [],
      };
    case "set_config_set": {
      const nextId = Number(p.id);
      state.activeConfigSetId = nextId;
      state.switchCalls.push({ method: "set_config_set", value: nextId });
      return { ok: true };
    }
    case "get_tree_state":
      return { allocatedNodes: [1001, 34882, 14429, 1004, 20686, 1006], overrides: {} };
    case "export_code":
      state.codeSeq += 1;
      if (state.emptyExportCode === true) {
        return { code: "" };
      }
      return { code: `MOCK_CODE_${state.activeItemSetId}_${state.codeSeq}` };
    case "import_code":
      state.activeItemSetId = 1;
      state.activeSkillSetId = 1;
      state.activeSpec = 1;
      state.activeConfigSetId = 1;
      if (state.driftAfterRestore === "recoverable") {
        state.driftedActive = false;
      }
      state.switchCalls.push({ method: "import_code", value: p.code });
      return { ok: true };
    default:
      return null;
  }
}

function createMultiSetTransport(state: MultiSetMockState): BridgeTransport {
  const base = createStatefulMockBridge().transport;
  return {
    start: () => base.start(),
    async request(req) {
      const p = isRecord(req.params) ? req.params : {};
      if (state.failOnMethod === req.method) {
        return err(
          new AppError("POE2-BRIDGE-ERROR", "BridgeError", `Injected failure on ${req.method}`, {
            exitCode: 2,
          }),
        );
      }
      if (
        req.method === "get_stats" &&
        state.failStatsAfterRestore === true &&
        state.restoreCompleted === true
      ) {
        return err(
          new AppError(
            "POE2-BRIDGE-ERROR",
            "BridgeError",
            "Injected post-restore get_stats failure",
            {
              exitCode: 2,
            },
          ),
        );
      }
      if (req.method === "set_item_set") {
        const nextId = Number(p.id);
        if (state.failRestoreOnMethod === "set_item_set" && nextId === 1) {
          return err(
            new AppError("POE2-BRIDGE-ERROR", "BridgeError", "Injected restore failure", {
              exitCode: 2,
            }),
          );
        }
        state.activeItemSetId = nextId;
        if (
          nextId === 1 &&
          state.switchCalls.some((c) => c.method === "set_item_set" && c.value === 2)
        ) {
          state.restoreCompleted = true;
          if (state.driftAfterRestore !== undefined) {
            state.driftedActive = true;
          }
        }
        state.switchCalls.push({ method: "set_item_set", value: nextId });
        return ok({ id: req.id, ok: true, durationMs: 1, result: { ok: true } });
      }
      const handled = handleMultiSetRequest(state, req.method, p);
      if (handled !== null) {
        return ok({ id: req.id, ok: true, durationMs: 1, result: handled });
      }
      return base.request(req);
    },
    health: () => base.health(),
    close: () => base.close(),
  };
}

function createTempEngineFixture(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-inspect-details-"));
  fs.mkdirSync(path.join(root, "PoE2", "TreeData", "0_5"), { recursive: true });
  fs.mkdirSync(path.join(root, "PoE2", "Data", "Skills"), { recursive: true });
  fs.mkdirSync(path.join(root, "Data", "poe2", "zh-rCN"), { recursive: true });

  fs.writeFileSync(path.join(root, "PoE2", "TreeData", "0_5", "tree.lua"), SAMPLE_TREE_LUA, "utf8");
  fs.writeFileSync(path.join(root, "PoE2", "Data", "Gems.lua"), SAMPLE_GEMS_LUA, "utf8");
  fs.writeFileSync(
    path.join(root, "PoE2", "Data", "Skills", "act_int.lua"),
    SAMPLE_SKILLS_LUA,
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "Data", "poe2", "zh-rCN", "passives.json"),
    JSON.stringify({
      entries: {
        "Advanced Thaumaturgy": "高等奇术",
        "Gemling Legionnaire": "宝石使",
        "Chaos Inoculation": "异灵之体",
        "Maximum Life becomes 1": "最大生命变成 1",
      },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "Data", "poe2", "zh-rCN", "gems.json"),
    JSON.stringify({ entries: { Spark: "电球" } }),
    "utf8",
  );
  return root;
}

describe("@pob4agents/analyzer — inspect tree/skill details and multi-set evaluation", () => {
  it("enriches inspectAllocatedTree with Ascendancy Notables, Keystones (en/zh), and tree specs while omitting small passives", async () => {
    const engineDir = createTempEngineFixture();
    try {
      const state: MultiSetMockState = {
        activeItemSetId: 1,
        activeSkillSetId: 1,
        activeSpec: 1,
        activeConfigSetId: 1,
        codeSeq: 0,
        switchCalls: [],
      };
      const worker = createTransportWorkerAdapter(createMultiSetTransport(state), {
        engineDir,
        pobVersion: "0.23.1",
      });

      const tree = await inspectAllocatedTree(worker);
      assert.equal(tree.allocatedNodes.length, 6);
      assert.equal(tree.ascendancyNotables.length, 1);
      assert.equal(tree.keystones.length, 1);
      assert.equal(tree.activeSpecId, 1);
      assert.equal(tree.specs.length, 2);
      assert.equal(tree.specs[0]?.active, true);
      assert.equal(tree.specs[1]?.title, "Boss Crit Tree");

      const asc = AllocatedTreeNotableEntrySchema.parse(tree.ascendancyNotables[0]);
      assert.equal(asc.name, "Advanced Thaumaturgy");
      assert.equal(asc.nameZh, "高等奇术");
      assert.equal(asc.ascendancyName, "Gemling Legionnaire");
      assert.equal(asc.ascendancyNameZh, "宝石使");
      assert.deepEqual(asc.stats, ["Gem Quality grants Socketed Skills an additional effect"]);

      const ks = AllocatedTreeNotableEntrySchema.parse(tree.keystones[0]);
      assert.equal(ks.name, "Chaos Inoculation");
      assert.equal(ks.nameZh, "异灵之体");
      assert.deepEqual(ks.statsZh, ["最大生命变成 1", "Immune to Chaos Damage"]);
    } finally {
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("enriches inspectSkillGroups with active skill base properties, inherent quality stats, external ascendancy quality separation, and skillSets", async () => {
    const engineDir = createTempEngineFixture();
    try {
      const state: MultiSetMockState = {
        activeItemSetId: 1,
        activeSkillSetId: 1,
        activeSpec: 1,
        activeConfigSetId: 1,
        codeSeq: 0,
        switchCalls: [],
      };
      const worker = createTransportWorkerAdapter(createMultiSetTransport(state), {
        engineDir,
        pobVersion: "0.23.1",
      });

      const skills = await inspectSkillGroups(worker);
      assert.equal(skills.activeSkillSetId, 1);
      assert.equal(skills.skillSets.length, 2);
      assert.equal(skills.activeSkillDetails.length, 1);

      const spark = ActiveSkillDetailSchema.parse(skills.activeSkillDetails[0]);
      assert.equal(spark.name, "Spark");
      assert.equal(spark.nameZh, "电球");
      assert.equal(spark.isMainGroup, true);
      assert.equal(spark.level, 20);
      assert.equal(spark.gemQuality, 20);
      assert.equal(spark.castTime, 0.7);
      assert.equal(spark.critChance, 9);
      assert.equal(spark.manaCost, 56);
      assert.equal(spark.inherentQualityStats.length, 1);
      assert.equal(spark.inherentQualityStats[0]?.stat, "base_projectile_speed_+%");
      assert.equal(spark.inherentQualityStats[0]?.source, "skill_inherent_quality");
      assert.equal(spark.inherentQualityStats[0]?.totalAtGemQuality, 30);
      assert.equal(spark.gemlingAltQualityStats.length, 1);
      assert.equal(spark.gemlingAltQualityStats[0]?.stat, "base_number_of_projectiles");
      assert.equal(spark.gemlingAltQualityStats[0]?.active, true);
      assert.equal(spark.gemlingAltQualityStats[0]?.totalAtGemQuality, 4);
      assert.equal(spark.gemlingAltQualityStats[0]?.source, "ascendancy_gemling_alt_quality");
      assert.deepEqual(spark.externalQualitySources, [
        "[Gemling Alt Quality Unlock] Gemling Legionnaire: Advanced Thaumaturgy — Gem Quality grants Socketed Skills an additional effect",
        "[Quality Bonus] Paragon — +5% to Quality of all Skills",
        "[Quality Bonus] Gemling Legionnaire: Skill Gem Quality — +2% to Quality of all Skills",
      ]);
      assert.match(spark.qualitySourceNote, /gemlingAltQualityStats/);
      assert.match(spark.qualitySourceNote, /Advanced Thaumaturgy/);

      // Gems flagged with isSupport=true (without legacy support=true) must be skipped as supports.
      const skippedSupportOnly = resolveActiveSkillDetails({
        groups: [
          {
            label: "Support Flag Check",
            enabled: true,
            gems: [
              {
                name: "Spark",
                nameSpec: "Spark",
                skillId: "SparkPlayer",
                level: 20,
                quality: 20,
                enabled: true,
                isSupport: true,
              },
            ],
          },
        ],
        mainSocketGroup: 1,
        engineDir,
      });
      assert.equal(skippedSupportOnly.length, 0);
    } finally {
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("exposes itemSets on inspectEquippedItems and all 4 sets on inspectBuildSets", async () => {
    const state: MultiSetMockState = {
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      switchCalls: [],
    };
    const worker = createTransportWorkerAdapter(createMultiSetTransport(state));

    const items = await inspectEquippedItems(worker);
    assert.equal(items.activeItemSetId, 1);
    assert.equal(items.itemSets.length, 2);
    assert.equal(items.itemSets[1]?.title, "Pinnacle Boss");

    const sets = await inspectBuildSets(worker);
    const parsed = BuildSetsSummarySchema.parse({
      activeItemSetId: sets.activeItemSetId,
      itemSets: sets.itemSets,
      activeSkillSetId: sets.activeSkillSetId,
      skillSets: sets.skillSets,
      activeSpecId: sets.activeSpecId,
      specs: sets.specs,
      activeConfigSetId: sets.activeConfigSetId,
      configSets: sets.configSets,
    });
    assert.equal(parsed.itemSets.length, 2);
    assert.equal(parsed.skillSets.length, 2);
    assert.equal(parsed.specs.length, 2);
    assert.equal(parsed.configSets.length, 2);
  });

  it("trial-switches multiple sets non-destructively (commit=false) and reliably restores in reverse order", async () => {
    const state: MultiSetMockState = {
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      switchCalls: [],
    };
    const worker = createTransportWorkerAdapter(createMultiSetTransport(state));

    const trial = await evaluateSetSwitch(worker, {
      specId: 2,
      itemSetId: 2,
      skillSetId: 2,
      configSetId: 2,
    });
    SetSwitchOutputSchema.parse(trial);

    assert.equal(trial.committed, false);
    assert.equal(trial.restored, true);
    assert.equal(trial.switches.length, 4);
    assert.ok((trial.delta.CombinedDPS?.delta ?? 0) > 0);
    assert.ok((trial.delta.TotalEHP?.delta ?? 0) < 0);

    // Every domain restored back to 1 in reverse order!
    assert.equal(state.activeSpec, 1);
    assert.equal(state.activeItemSetId, 1);
    assert.equal(state.activeSkillSetId, 1);
    assert.equal(state.activeConfigSetId, 1);
    assert.deepEqual(
      state.switchCalls.map((c) => `${c.method}:${String(c.value)}`),
      [
        "set_active_spec:2",
        "set_item_set:2",
        "set_skill_set:2",
        "set_config_set:2",
        "set_config_set:1",
        "set_skill_set:1",
        "set_item_set:1",
        "set_active_spec:1",
      ],
    );
  });

  it("restores already-switched sets inside finally on mid-switch failure and falls back to import_code if direct restore fails", async () => {
    const failMid: MultiSetMockState = {
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      failOnMethod: "set_skill_set",
      switchCalls: [],
    };
    const w1 = createTransportWorkerAdapter(createMultiSetTransport(failMid));
    await assert.rejects(
      () => evaluateSetSwitch(w1, { specId: 2, itemSetId: 2, skillSetId: 2 }),
      /Injected failure on set_skill_set/,
    );
    assert.equal(failMid.activeSpec, 1);
    assert.equal(failMid.activeItemSetId, 1);
    assert.equal(w1.hasLoadedBuild, true);

    // When both mid-switch AND rollback fail, mark worker.hasLoadedBuild = false so slot rehydrates cleanly.
    const failMidAndRestore: MultiSetMockState = {
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      failOnMethod: "set_skill_set",
      failRestoreOnMethod: "set_item_set",
      emptyExportCode: true,
      switchCalls: [],
    };
    const wFailedRollback = createTransportWorkerAdapter(
      createMultiSetTransport(failMidAndRestore),
    );
    assert.equal(wFailedRollback.hasLoadedBuild, true);
    await assert.rejects(
      () => evaluateSetSwitch(wFailedRollback, { specId: 2, itemSetId: 2, skillSetId: 2 }),
      /Injected failure on set_skill_set/,
    );
    assert.equal(wFailedRollback.hasLoadedBuild, false);

    const failRestore: MultiSetMockState = {
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      failRestoreOnMethod: "set_item_set",
      switchCalls: [],
    };
    const w2 = createTransportWorkerAdapter(createMultiSetTransport(failRestore), {
      lastGoodCode: "INITIAL_GOOD_CODE",
    });
    const res = await evaluateSetSwitch(w2, { itemSetId: 2 });
    assert.equal(res.restored, true);
    assert.match(res.restoreFallback ?? "", /import_code fallback/);
    assert.equal(failRestore.activeItemSetId, 1);
  });

  it("commits set switch with undo history on commit=true, rolls back if export_code fails, and rejects no-op / invalid IDs", async () => {
    const state: MultiSetMockState = {
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      switchCalls: [],
    };
    const history = createInMemorySlotHistory("main", "BEFORE_CODE");
    const worker = createTransportWorkerAdapter(createMultiSetTransport(state), {
      lastGoodCode: "BEFORE_CODE",
      slotHistory: history,
    });

    const committed = await evaluateSetSwitch(worker, { itemSetId: 2 }, { commit: true });
    assert.equal(committed.committed, true);
    assert.equal(committed.restored, false);
    assert.equal(state.activeItemSetId, 2);
    assert.equal(committed.undoDepth, 1);

    // No-op when already active
    await assert.rejects(
      () => evaluateSetSwitch(worker, { itemSetId: 2 }),
      (e: unknown) => e instanceof AppError && e.code === "POE2-NO-OP",
    );
    // No-op when empty target
    await assert.rejects(
      () => evaluateSetSwitch(worker, {}),
      (e: unknown) => e instanceof AppError && e.code === "POE2-NO-OP",
    );
    // Invalid IDs (unknown, fractional, empty, unsafe integer) rejected cleanly without truncation
    for (const badSpec of [
      { itemSetId: 99 },
      { itemSetId: 1.5 },
      { itemSetId: "1.5" },
      { itemSetId: "   " },
      { itemSetId: "9007199254740993" },
      { specId: 1.5 },
      { specId: 0 },
    ]) {
      await assert.rejects(
        () => evaluateSetSwitch(worker, badSpec),
        (e: unknown) => e instanceof AppError && e.code === "POE2-INVALID-ARGS",
        `Expected POE2-INVALID-ARGS for ${JSON.stringify(badSpec)}`,
      );
    }

    // Export failure during commit must roll back set switch and keep history intact
    state.failOnMethod = "export_code";
    await assert.rejects(
      () => evaluateSetSwitch(worker, { itemSetId: 1 }, { commit: true }),
      /Injected failure on export_code/,
    );
    assert.equal(state.activeItemSetId, 2);
    assert.equal(history.getDepths().undoDepth, 1);

    // Empty export_code during commit must reject with POE2-BRIDGE-ERROR and roll back cleanly
    state.failOnMethod = undefined;
    state.emptyExportCode = true;
    const prevGoodCode = worker.lastGoodCode;
    await assert.rejects(
      () => evaluateSetSwitch(worker, { itemSetId: 1 }, { commit: true }),
      (e: unknown) =>
        e instanceof AppError &&
        e.code === "POE2-BRIDGE-ERROR" &&
        /empty build share code/i.test(e.message),
    );
    assert.equal(state.activeItemSetId, 2);
    assert.equal(worker.lastGoodCode, prevGoodCode);
    assert.equal(history.getDepths().undoDepth, 1);
  });

  it("fails closed when a requested domain snapshot RPC throws before mutating the worker", async () => {
    const state: MultiSetMockState = {
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      failOnMethod: "list_items",
      switchCalls: [],
    };
    const worker = createTransportWorkerAdapter(createMultiSetTransport(state), {
      lastGoodCode: "GOOD_CODE",
    });

    await assert.rejects(
      () => evaluateSetSwitch(worker, { itemSetId: 2 }),
      (e: unknown) =>
        e instanceof AppError &&
        e.code === "POE2-BRIDGE-ERROR" &&
        /Injected failure on list_items/.test(e.message),
    );
    assert.equal(state.activeItemSetId, 1);
    assert.equal(state.switchCalls.length, 0);
  });

  it("forces import_code rollback when fromId is null and rejects instead of claiming restored=true when no fallback code exists", async () => {
    // 1. Missing activeItemSetId (fromId=null) with valid fallback code -> must trigger import_code fallback.
    const withFallback: MultiSetMockState = {
      activeItemSetId: null,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      switchCalls: [],
    };
    const wWithFallback = createTransportWorkerAdapter(createMultiSetTransport(withFallback), {
      lastGoodCode: "SNAPSHOT_CODE",
    });
    const trial = await evaluateSetSwitch(wWithFallback, { itemSetId: 2 });
    assert.equal(trial.restored, true);
    assert.match(trial.restoreFallback ?? "", /original active set ID was unavailable/);
    assert.match(trial.restoreFallback ?? "", /import_code fallback/);
    assert.equal(withFallback.activeItemSetId, 1);
    assert.ok(withFallback.switchCalls.some((c) => c.method === "import_code"));

    // 2. Missing activeItemSetId (fromId=null) with NO fallback code -> must throw instead of reporting restored=true.
    const noFallback: MultiSetMockState = {
      activeItemSetId: null,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      emptyExportCode: true,
      switchCalls: [],
    };
    const wNoFallback = createTransportWorkerAdapter(createMultiSetTransport(noFallback));
    await assert.rejects(
      () => evaluateSetSwitch(wNoFallback, { itemSetId: 2 }),
      (e: unknown) =>
        e instanceof AppError &&
        e.code === "POE2-BRIDGE-ERROR" &&
        /original active set ID was unavailable/.test(e.message),
    );
  });

  it("verifies post-restore digest on commit=false, recovers via import_code on drift, and marks restored=false with warning if drift persists or capture fails", async () => {
    // 1. Direct restore returns ok but leaves stat drift -> import_code reload clears drift -> restored=true with fallback warning.
    const recoverable: MultiSetMockState = {
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      driftAfterRestore: "recoverable",
      switchCalls: [],
    };
    const wRecoverable = createTransportWorkerAdapter(createMultiSetTransport(recoverable), {
      lastGoodCode: "RECOVERABLE_CODE",
    });
    const recRes = await evaluateSetSwitch(wRecoverable, { itemSetId: 2 });
    assert.equal(recRes.restored, true);
    assert.match(recRes.restoreFallback ?? "", /Post-restore state drift detected/);
    assert.match(recRes.restoreFallback ?? "", /import_code fallback/);
    assert.ok(recRes.warnings?.some((w) => w.includes("Post-restore state drift detected")));
    assert.ok(recoverable.switchCalls.some((c) => c.method === "import_code"));

    // 2. Direct restore returns ok and digest stays drifted even after import_code reload -> restored=false + [set-restore-unverified] warning.
    const persistent: MultiSetMockState = {
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      driftAfterRestore: "persistent",
      switchCalls: [],
    };
    const wPersistent = createTransportWorkerAdapter(createMultiSetTransport(persistent), {
      lastGoodCode: "PERSISTENT_CODE",
    });
    const persRes = await evaluateSetSwitch(wPersistent, { itemSetId: 2 });
    SetSwitchOutputSchema.parse(persRes);
    assert.equal(persRes.committed, false);
    assert.equal(persRes.restored, false);
    assert.equal(wPersistent.hasLoadedBuild, false);
    assert.ok(persRes.warnings?.some((w) => w.startsWith("[set-restore-unverified]")));
    assert.ok(persistent.switchCalls.some((c) => c.method === "import_code"));

    // 3. Direct restore returns ok, post-restore captureDigest throws, and no fallbackCode exists -> restored=false + warning.
    const unverifiable: MultiSetMockState = {
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      codeSeq: 0,
      emptyExportCode: true,
      failStatsAfterRestore: true,
      switchCalls: [],
    };
    const wUnverifiable = createTransportWorkerAdapter(createMultiSetTransport(unverifiable));
    const unvRes = await evaluateSetSwitch(wUnverifiable, { itemSetId: 2 });
    assert.equal(unvRes.committed, false);
    assert.equal(unvRes.restored, false);
    assert.ok(
      unvRes.warnings?.some(
        (w) =>
          w.startsWith("[set-restore-unverified]") &&
          w.includes("post-restore captureDigest failed"),
      ),
    );
  });
});
