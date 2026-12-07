// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  appendRedTextGateWarningIfNeeded,
  type BridgeLoadClient,
  markSlotRedTextProbeDegraded,
  type RedTextGateSlotState,
} from "@pob4agents/analyzer";
import { isRecord, readOptionalString, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import type { EngineCaller } from "@pob4agents/lua-bridge";
import { loadMcpServerConfig, type McpEngineWorker, startMcpHttpServer } from "../src/index.js";
import { projectInspectForMcp } from "../src/tools/inspect_projection.js";
import { callModernTool, tenantAuthMiddleware } from "./helpers/stateful_mcp_worker.js";

function createMockEngineWithTreeAndSkills(rootDir: string): string {
  const poe2Dir = path.join(rootDir, "PoE2");
  const treeDir = path.join(poe2Dir, "TreeData", "0_5");
  const skillsDir = path.join(poe2Dir, "Data", "Skills");
  fs.mkdirSync(treeDir, { recursive: true });
  fs.mkdirSync(skillsDir, { recursive: true });

  fs.writeFileSync(
    path.join(treeDir, "tree.lua"),
    [
      "return {",
      "  nodes = {",
      "    [101] = {",
      '      name = "Altered Flesh",',
      '      ascendancyName = "Infernalist",',
      "      isNotable = true,",
      '      stats = { "20% of Cold Damage taken as Fire Damage", "Skills gain +10% Quality while in Demon Form" },',
      "    },",
      "    [202] = {",
      '      name = "Chaos Inoculation",',
      "      isKeystone = true,",
      '      stats = { "Maximum Life becomes 1", "Immune to Chaos Damage" },',
      "    },",
      "  },",
      "}",
    ].join("\n"),
    "utf8",
  );

  fs.writeFileSync(
    path.join(skillsDir, "act_int.lua"),
    [
      "local skills = ...",
      'skills["SparkPlayer"] = {',
      '  name = "Spark",',
      '  description = "Launches unpredictable sparks that move randomly until they hit an enemy.",',
      "  castTime = 0.7,",
      "  baseFlags = { spell = true, projectile = true },",
      "  qualityStats = {",
      '    { "base_number_of_projectiles", 0.2 },',
      "  },",
      "  levels = {",
      "    [20] = { critChance = 9, manaMultiplier = 100, cost = { Mana = 42 } },",
      "  },",
      "}",
    ].join("\n"),
    "utf8",
  );

  return rootDir;
}

interface MultiSetWorkerState {
  activeItemSetId: number;
  activeSkillSetId: number;
  activeSpecId: number;
  activeConfigSetId: number;
}

function buildMultiSetXml(st: MultiSetWorkerState): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    '  <Build level="95" className="Witch" ascendClassName="Infernalist" />',
    "  <Notes>Multi-set build notes</Notes>",
    `  <Tree activeSpec="${st.activeSpecId}">`,
    '    <Spec title="Mapping Tree" treeVersion="0_5" classId="1" nodes="101,202" />',
    '    <Spec title="Bossing Tree" treeVersion="0_5" classId="1" nodes="101,202,303" />',
    "  </Tree>",
    `  <Items activeItemSet="${st.activeItemSetId}">`,
    '    <Item id="1">Rarity: RARE\nMapping Wand\nAttuned Wand\nImplicits: 0\n+60% increased Spell Damage</Item>',
    '    <Item id="2">Rarity: RARE\nBossing Wand\nAttuned Wand\nImplicits: 0\n+120% increased Spell Damage</Item>',
    '    <ItemSet id="1" title="Mapping Gear"><Slot name="Weapon 1" itemId="1" /></ItemSet>',
    '    <ItemSet id="2" title="Bossing Gear"><Slot name="Weapon 1" itemId="2" /></ItemSet>',
    "  </Items>",
    `  <Skills activeSkillSet="${st.activeSkillSetId}">`,
    '    <SkillSet id="1" title="Clear Setup" />',
    '    <SkillSet id="2" title="Single Target" />',
    "  </Skills>",
    `  <Config activeConfigSet="${st.activeConfigSetId}">`,
    '    <ConfigSet id="1" title="Map Config" />',
    '    <ConfigSet id="2" title="Pinnacle Boss" />',
    "  </Config>",
    "</PathOfBuilding2>",
  ].join("\n");
}

function parseMultiSetStateFromXml(xml: string): MultiSetWorkerState {
  const readAttr = (name: string): number => {
    const m = new RegExp(`${name}="(\\d+)"`).exec(xml);
    return m?.[1] !== undefined ? Number.parseInt(m[1], 10) : 1;
  };
  return {
    activeItemSetId: readAttr("activeItemSet"),
    activeSkillSetId: readAttr("activeSkillSet"),
    activeSpecId: readAttr("activeSpec"),
    activeConfigSetId: readAttr("activeConfigSet"),
  };
}

function buildMultiSetStatsPayload(state: MultiSetWorkerState): Record<string, unknown> {
  const itemBonus = state.activeItemSetId === 2 ? 40_000 : 0;
  const skillBonus = state.activeSkillSetId === 2 ? 25_000 : 0;
  const specBonus = state.activeSpecId === 2 ? 30_000 : 0;
  const cfgBonus = state.activeConfigSetId === 2 ? 15_000 : 0;
  const dps = 100_000 + itemBonus + skillBonus + specBonus + cfgBonus;
  return {
    stats: {
      CombinedDPS: dps,
      TotalDPS: dps,
      TotalEHP: 42_000 + specBonus / 10,
      Life: 2100,
      EnergyShield: 4200,
      Mana: 900,
      Spirit: 160,
      SpiritUnreserved: 25,
      FireResist: 75,
      ColdResist: 75,
      LightningResist: 75,
      ChaosResist: 75,
    },
  };
}

function buildMultiSetListPayload(
  method: "list_specs" | "list_items" | "list_skills" | "list_config",
  state: MultiSetWorkerState,
): Record<string, unknown> {
  switch (method) {
    case "list_specs":
      return {
        activeSpec: state.activeSpecId,
        specs: [
          {
            index: 1,
            title: "Mapping Tree",
            treeVersion: "0_5",
            className: "Witch",
            ascendClassName: "Infernalist",
            points: 112,
          },
          {
            index: 2,
            title: "Bossing Tree",
            treeVersion: "0_5",
            className: "Witch",
            ascendClassName: "Infernalist",
            points: 118,
          },
        ],
      };
    case "list_items":
      return {
        activeItemSetId: state.activeItemSetId,
        itemSets: [
          { id: 1, title: "Mapping Gear" },
          { id: 2, title: "Bossing Gear" },
        ],
        slots: [{ name: "Weapon 1", selItemId: state.activeItemSetId, shown: true }],
        items: [
          {
            id: 1,
            name: "Mapping Wand",
            baseName: "Attuned Wand",
            rarity: "RARE",
            raw: "Rarity: RARE\nMapping Wand\nAttuned Wand\nImplicits: 0\n+60% increased Spell Damage",
          },
          {
            id: 2,
            name: "Bossing Wand",
            baseName: "Attuned Wand",
            rarity: "RARE",
            raw: "Rarity: RARE\nBossing Wand\nAttuned Wand\nImplicits: 0\n+120% increased Spell Damage",
          },
        ],
      };
    case "list_skills":
      return {
        mainSocketGroup: 1,
        activeSkillSetId: state.activeSkillSetId,
        skillSets: [
          { id: 1, title: "Clear Setup" },
          { id: 2, title: "Single Target" },
        ],
        groups: [
          {
            index: 1,
            enabled: true,
            label: "Main Spark",
            gems: [
              {
                nameSpec: "Spark",
                skillId: "SparkPlayer",
                level: 20,
                quality: 20,
                enabled: true,
                isSupport: false,
              },
            ],
          },
        ],
      };
    case "list_config":
      return {
        activeConfigSetId: state.activeConfigSetId,
        configSets: [
          { id: 1, title: "Map Config" },
          { id: 2, title: "Pinnacle Boss" },
        ],
        vars: {},
        inputs: {},
        customMods: "",
      };
  }
}

function createMultiSetTestWorker(
  workerId: string,
  engineDir: string,
  options: {
    readonly redTextItems?: readonly Readonly<Record<string, unknown>>[] | undefined;
  } = {},
): McpEngineWorker {
  let alive = true;
  let lastGoodCode: string | null = null;
  let hasLoadedBuild = false;
  let reqCount = 0;
  let state: MultiSetWorkerState = {
    activeItemSetId: 1,
    activeSkillSetId: 1,
    activeSpecId: 1,
    activeConfigSetId: 1,
  };

  const renderXml = (): string => buildMultiSetXml(state);

  const call: EngineCaller = async (method, params) => {
    reqCount += 1;
    const p: Record<string, unknown> = isRecord(params) ? params : {};
    switch (method) {
      case "import_code": {
        const code = readOptionalString(p, "code") ?? "";
        state = parseMultiSetStateFromXml(shareCodeToXml(code));
        return { ok: true };
      }
      case "get_build_info":
        return {
          level: 95,
          classId: 1,
          className: "Witch",
          ascendClassName: "Infernalist",
          treeVersion: "0_5",
          points: { used: 112, usedMax: 123, ascUsed: 8, ascMax: 8 },
        };
      case "get_stats":
        return buildMultiSetStatsPayload(state);
      case "get_notes":
        return { text: "Multi-set build notes" };
      case "save_xml":
        return { xml: renderXml() };
      case "export_code":
        return { code: xmlToShareCode(renderXml()) };
      case "get_tree_state":
        return { allocatedNodes: [101, 202], overrides: {}, treeVersion: "0_5" };
      case "get_weapon_set_state":
        return { skillWeaponSets: [] };
      case "list_specs":
      case "list_items":
      case "list_skills":
      case "list_config":
        return buildMultiSetListPayload(method, state);
      case "set_item_set": {
        const id = Number(p.id);
        state = { ...state, activeItemSetId: id };
        return { ok: true, activeItemSetId: id };
      }
      case "set_skill_set": {
        const id = Number(p.id);
        state = { ...state, activeSkillSetId: id };
        return { ok: true, activeSkillSetId: id };
      }
      case "set_active_spec": {
        const index = Number(p.index);
        state = { ...state, activeSpecId: index };
        return { ok: true, activeSpec: index };
      }
      case "set_config_set": {
        const id = Number(p.id);
        state = { ...state, activeConfigSetId: id };
        return { ok: true, activeConfigSetId: id };
      }
      case "red_text_probe":
        return {
          ascendClassName: "Infernalist",
          items: options.redTextItems ?? [],
          passives: [],
          customMods: [],
          unsimulatedSkills: [],
          foxIdolUnsimulated: [],
        };
      case "get_engine_diagnostics":
        return { bridgeHealthy: true };
      default:
        return { ok: true };
    }
  };

  const analyzerWorker: AnalyzerWorker = {
    slotName: workerId,
    get lastGoodCode() {
      return lastGoodCode;
    },
    set lastGoodCode(v: string | null) {
      lastGoodCode = v;
    },
    get hasLoadedBuild() {
      return hasLoadedBuild;
    },
    set hasLoadedBuild(v: boolean) {
      hasLoadedBuild = v;
    },
    pobVersion: "0.14.0-test",
    engineDir,
    isAlive: () => alive,
    getGeneration: () => 1,
    getRequestCount: () => reqCount,
    getCaps: () => ({ cowSnapshot: true }),
    call,
    async callBatch(calls) {
      const out: Record<string, unknown>[] = [];
      for (const c of calls) {
        out.push(await call(c.method, c.params ?? {}));
      }
      return out;
    },
    getEngineDiagnostics: () => call("get_engine_diagnostics", {}),
  };

  const loadClient: BridgeLoadClient = {
    call,
    getCaps: () => ({ cowSnapshot: true }),
    recordLoadedBuild(code) {
      lastGoodCode = code;
      hasLoadedBuild = true;
    },
  };

  return {
    workerId,
    analyzerWorker,
    loadClient,
    isAlive: () => alive,
    async close() {
      alive = false;
    },
  };
}

describe("MCP enriched inspect views (tree/skills/items/sets) and what_if switch_set", () => {
  it("exposes ascendancy/keystone verbatim text, active skill inherent vs external quality, and 4-domain set lists", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-inspect-enrich-"));
    const engineDir = createMockEngineWithTreeAndSkills(path.join(dir, "engine"));
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: path.join(dir, "data"), engineDir },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createMultiSetTestWorker(id, engineDir),
    });

    try {
      const initialXml = buildMultiSetXml({
        activeItemSetId: 1,
        activeSkillSetId: 1,
        activeSpecId: 1,
        activeConfigSetId: 1,
      });
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: initialXml,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id);

      // 1. view='tree': ascendancyNotables, keystones, activeSpecId, specs.
      const tree = await callModernTool(server, "token-alice", "poe2_inspect_build", {
        build_id: buildId,
        view: "tree",
      });
      assert.equal(tree.isError, false);
      assert.equal(tree.payload.activeSpecId, 1);
      assert.ok(Array.isArray(tree.payload.specs) && tree.payload.specs.length === 2);
      assert.ok(
        Array.isArray(tree.payload.ascendancyNotables) &&
          tree.payload.ascendancyNotables.length === 1,
      );
      const ascEntry = tree.payload.ascendancyNotables[0];
      assert.ok(isRecord(ascEntry));
      assert.equal(ascEntry.name, "Altered Flesh");
      assert.ok(Array.isArray(ascEntry.stats) && ascEntry.stats.length === 2);
      assert.ok(Array.isArray(tree.payload.keystones) && tree.payload.keystones.length === 1);
      const ksEntry = tree.payload.keystones[0];
      assert.ok(isRecord(ksEntry));
      assert.equal(ksEntry.name, "Chaos Inoculation");

      // 2. view='skills': activeSkillDetails (inherentQualityStats vs externalQualitySources) + skillSets.
      const skills = await callModernTool(server, "token-alice", "poe2_inspect_build", {
        build_id: buildId,
        view: "skills",
      });
      assert.equal(skills.isError, false);
      assert.equal(skills.payload.activeSkillSetId, 1);
      assert.ok(Array.isArray(skills.payload.skillSets) && skills.payload.skillSets.length === 2);
      assert.ok(
        Array.isArray(skills.payload.activeSkillDetails) &&
          skills.payload.activeSkillDetails.length === 1,
      );
      const sparkDetail = skills.payload.activeSkillDetails[0];
      assert.ok(isRecord(sparkDetail));
      assert.equal(sparkDetail.name, "Spark");
      assert.equal(sparkDetail.gemQuality, 20);
      assert.ok(
        Array.isArray(sparkDetail.inherentQualityStats) &&
          sparkDetail.inherentQualityStats.length === 1,
      );
      assert.equal(typeof sparkDetail.qualitySourceNote, "string");
      assert.ok(
        Array.isArray(sparkDetail.externalQualitySources) &&
          sparkDetail.externalQualitySources.some(
            (src) => typeof src === "string" && src.includes("Altered Flesh"),
          ),
      );

      // 3. view='items': itemSets + activeItemSetId.
      const items = await callModernTool(server, "token-alice", "poe2_inspect_build", {
        build_id: buildId,
        view: "items",
      });
      assert.equal(items.isError, false);
      assert.equal(items.payload.activeItemSetId, 1);
      assert.ok(Array.isArray(items.payload.itemSets) && items.payload.itemSets.length === 2);

      // 4. view='sets': all 4 set domains in one read-only call.
      const sets = await callModernTool(server, "token-alice", "poe2_inspect_build", {
        build_id: buildId,
        view: "sets",
      });
      assert.equal(sets.isError, false);
      assert.equal(sets.payload.activeItemSetId, 1);
      assert.equal(sets.payload.activeSkillSetId, 1);
      assert.equal(sets.payload.activeSpecId, 1);
      assert.equal(sets.payload.activeConfigSetId, 1);
      assert.ok(Array.isArray(sets.payload.itemSets) && sets.payload.itemSets.length === 2);
      assert.ok(Array.isArray(sets.payload.skillSets) && sets.payload.skillSets.length === 2);
      assert.ok(Array.isArray(sets.payload.specs) && sets.payload.specs.length === 2);
      assert.ok(Array.isArray(sets.payload.configSets) && sets.payload.configSets.length === 2);

      // 5. Inspect budget guard drops low-priority allocatedNodes/weaponSetState before losing notables.
      const bloatedTree = {
        ...tree.payload,
        allocatedNodes: Array.from({ length: 1200 }, (_, i) => i + 1000),
        weaponSetState: { blob: "x".repeat(4000) },
      };
      const boundedTree = projectInspectForMcp("tree", bloatedTree, 2500);
      assert.equal(boundedTree.weaponSetStateOmitted, true);
      assert.equal(boundedTree.allocatedNodesOmitted, true);
      assert.ok(Array.isArray(boundedTree.ascendancyNotables));
      assert.ok(Array.isArray(boundedTree.keystones));
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports non-destructive dry-run and committed switch_set with cache invalidation and strict boundary guards", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-switch-set-"));
    const engineDir = createMockEngineWithTreeAndSkills(path.join(dir, "engine"));
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: path.join(dir, "data"), engineDir },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createMultiSetTestWorker(id, engineDir),
    });

    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: buildMultiSetXml({
          activeItemSetId: 1,
          activeSkillSetId: 1,
          activeSpecId: 1,
          activeConfigSetId: 1,
        }),
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id);

      // Warm view='sets' cache at rev 1.
      const setsRev1 = await callModernTool(server, "token-alice", "poe2_inspect_build", {
        build_id: buildId,
        view: "sets",
      });
      assert.equal(setsRev1.isError, false);
      assert.equal(setsRev1.payload.activeItemSetId, 1);

      // 1. Dry-run (default commit=false) trial-switches itemSetId="2" & specId=2 and rolls back cleanly.
      const dryRun = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "switch_set",
        build_id: buildId,
        itemSetId: "2",
        specId: 2,
      });
      assert.equal(dryRun.isError, false);
      assert.equal(dryRun.payload.committed, false);
      assert.equal(dryRun.payload.applied, false);
      assert.equal(dryRun.payload.restored, true);
      assert.equal(dryRun.payload.verified, true);
      assert.equal(dryRun.payload.revision, 1);
      assert.ok(Array.isArray(dryRun.payload.switches) && dryRun.payload.switches.length === 2);
      assert.ok(isRecord(dryRun.payload.delta) && isRecord(dryRun.payload.delta.CombinedDPS));
      assert.equal(dryRun.payload.delta.CombinedDPS.before, 100_000);
      assert.equal(dryRun.payload.delta.CombinedDPS.after, 170_000);
      assert.equal(dryRun.payload.delta.CombinedDPS.delta, 70_000);

      // Build state remains untouched after dry-run.
      const exportAfterDry = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "xml",
      });
      assert.equal(exportAfterDry.isError, false);
      assert.ok(String(exportAfterDry.payload.xml).includes('activeItemSet="1"'));
      assert.ok(String(exportAfterDry.payload.xml).includes('activeSpec="1"'));

      // 2. Commit (commit=true) persists all 4 switched sets, increments revision, and invalidates view='sets' cache.
      const committed = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "switch_set",
        build_id: buildId,
        itemSetId: 2,
        skillSetId: "2",
        specId: 2,
        configSetId: "2",
        commit: true,
      });
      assert.equal(committed.isError, false);
      assert.equal(committed.payload.committed, true);
      assert.equal(committed.payload.applied, true);
      assert.equal(committed.payload.verified, true);
      assert.equal(committed.payload.revision, 2);
      assert.ok(isRecord(committed.payload.delta) && isRecord(committed.payload.delta.CombinedDPS));
      assert.equal(committed.payload.delta.CombinedDPS.after, 210_000);

      const setsRev2 = await callModernTool(server, "token-alice", "poe2_inspect_build", {
        build_id: buildId,
        view: "sets",
      });
      assert.equal(setsRev2.isError, false);
      assert.equal(setsRev2.payload.activeItemSetId, 2);
      assert.equal(setsRev2.payload.activeSkillSetId, 2);
      assert.equal(setsRev2.payload.activeSpecId, 2);
      assert.equal(setsRev2.payload.activeConfigSetId, 2);

      const exportAfterCommit = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "xml",
      });
      assert.equal(exportAfterCommit.isError, false);
      assert.equal(exportAfterCommit.payload.revision, 2);
      assert.ok(String(exportAfterCommit.payload.xml).includes('activeItemSet="2"'));
      assert.ok(String(exportAfterCommit.payload.xml).includes('activeSkillSet="2"'));
      assert.ok(String(exportAfterCommit.payload.xml).includes('activeSpec="2"'));
      assert.ok(String(exportAfterCommit.payload.xml).includes('activeConfigSet="2"'));

      // 3. Strict validation & management boundary guards.
      const noTarget = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "switch_set",
        build_id: buildId,
      });
      assert.equal(noTarget.isError, true);
      assert.ok(isRecord(noTarget.payload.error));
      assert.equal(noTarget.payload.error.code, "POE2-INVALID-ARGS");

      const crossBranch = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "switch_set",
        build_id: buildId,
        itemSetId: "1",
        slot: "Weapon 1",
      });
      assert.equal(crossBranch.isError, true);
      assert.ok(isRecord(crossBranch.payload.error));
      assert.equal(crossBranch.payload.error.code, "POE2-INVALID-ARGS");

      const alreadyActive = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "switch_set",
        build_id: buildId,
        itemSetId: "2",
      });
      assert.equal(alreadyActive.isError, true);
      assert.ok(isRecord(alreadyActive.payload.error));
      assert.equal(alreadyActive.payload.error.code, "POE2-INVALID-ARGS");

      const missingSet = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "switch_set",
        build_id: buildId,
        itemSetId: "99",
      });
      assert.equal(missingSet.isError, true);
      assert.ok(isRecord(missingSet.payload.error));
      assert.equal(missingSet.payload.error.code, "POE2-INVALID-ARGS");

      // Zero, negative, fractional, whitespace, and non-safe integer set/spec IDs are rejected consistently.
      for (const badPayload of [
        { itemSetId: "0" },
        { itemSetId: 0 },
        { itemSetId: "1.5" },
        { itemSetId: "   " },
        { itemSetId: "9007199254740993" },
        { skillSetId: "00" },
        { configSetId: "-1" },
        { specId: "0" },
        { specId: "9007199254740993" },
      ] as const) {
        const rejected = await callModernTool(server, "token-alice", "poe2_what_if", {
          action: "switch_set",
          build_id: buildId,
          ...badPayload,
        });
        assert.equal(
          rejected.isError,
          true,
          `Expected rejection for ${JSON.stringify(badPayload)}`,
        );
      }

      // Set management write verbs (create/rename/delete) are never exposed.
      for (const forbiddenAction of ["create_set", "rename_set", "delete_set"] as const) {
        const res = await callModernTool(server, "token-alice", "poe2_what_if", {
          action: forbiddenAction,
          build_id: buildId,
        });
        assert.equal(res.isError, true);
      }
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces red-text gate on switch_set(commit=true) until explicit red_text_ack matches", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-switch-gate-"));
    const engineDir = createMockEngineWithTreeAndSkills(path.join(dir, "engine"));
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: path.join(dir, "data"), engineDir },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) =>
        createMultiSetTestWorker(id, engineDir, {
          redTextItems: [
            {
              slot: "Body Armour",
              itemName: "Temporalis",
              rarity: "UNIQUE",
              inWeaponSetActive: true,
              line: "Gain 25% of Damage as Extra Chaos Damage",
            },
          ],
        }),
    });

    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: buildMultiSetXml({
          activeItemSetId: 1,
          activeSkillSetId: 1,
          activeSpecId: 1,
          activeConfigSetId: 1,
        }),
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id);
      assert.ok(isRecord(imp.payload.redTextGate));
      assert.equal(imp.payload.redTextGate.required, true);
      const gateKey = String(imp.payload.redTextGate.gateKey);

      // MCP warnings use MCP tool/parameter names and never leak CLI flags.
      assert.ok(Array.isArray(imp.payload.warnings));
      const importGateWarn = imp.payload.warnings.find(
        (w): w is string => typeof w === "string" && w.startsWith("[RED-TEXT-GATE]"),
      );
      assert.ok(importGateWarn !== undefined);
      assert.ok(importGateWarn.includes("poe2_diagnose_build"));
      assert.ok(importGateWarn.includes("red_text_ack"));
      assert.ok(!importGateWarn.includes("pob2 audit"));
      assert.ok(!importGateWarn.includes("--red-text-ack"));

      const diag = await callModernTool(server, "token-alice", "poe2_diagnose_build", {
        build_id: buildId,
      });
      assert.equal(diag.isError, false);
      assert.ok(Array.isArray(diag.payload.warnings));
      for (const warn of diag.payload.warnings) {
        assert.ok(typeof warn === "string");
        assert.ok(
          !warn.includes("pob2 audit"),
          `CLI wording leaked into diagnose warning: ${warn}`,
        );
        assert.ok(
          !warn.includes("--red-text-ack"),
          `CLI flag leaked into diagnose warning: ${warn}`,
        );
      }

      const dryWarnRes = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "switch_set",
        build_id: buildId,
        itemSetId: "2",
      });
      assert.equal(dryWarnRes.isError, false);
      assert.ok(Array.isArray(dryWarnRes.payload.warnings));
      const dryGateWarn = dryWarnRes.payload.warnings.find(
        (w): w is string => typeof w === "string" && w.startsWith("[RED-TEXT-GATE]"),
      );
      assert.ok(dryGateWarn !== undefined);
      assert.ok(dryGateWarn.includes("red_text_ack"));
      assert.ok(!dryGateWarn.includes("--red-text-ack"));
      assert.ok(!dryGateWarn.includes("pob2 audit"));

      // Degraded probe warning on MCP surface also omits CLI commands.
      const degradedState: RedTextGateSlotState = { rev: 1 };
      markSlotRedTextProbeDegraded(degradedState);
      const degradedMcp = appendRedTextGateWarningIfNeeded(
        degradedState,
        { required: false, coreCount: 0, gateKey: null },
        undefined,
        {},
        1,
        "mcp",
      );
      assert.ok(Array.isArray(degradedMcp.warnings));
      assert.ok(String(degradedMcp.warnings[0]).includes("poe2_diagnose_build"));
      assert.ok(!String(degradedMcp.warnings[0]).includes("pob2 audit"));

      const blocked = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "switch_set",
        build_id: buildId,
        itemSetId: "2",
        commit: true,
      });
      assert.equal(blocked.isError, true);
      assert.ok(isRecord(blocked.payload.error));
      assert.equal(blocked.payload.error.code, "POE2-RED-TEXT-GATE");

      const allowed = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "switch_set",
        build_id: buildId,
        itemSetId: "2",
        commit: true,
        red_text_ack: gateKey,
      });
      assert.equal(allowed.isError, false);
      assert.equal(allowed.payload.committed, true);
      assert.equal(allowed.payload.revision, 2);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
