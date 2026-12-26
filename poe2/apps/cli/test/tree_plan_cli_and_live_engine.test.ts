// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  buildTreePlan,
  createBridgeClientWorkerAdapter,
  rankTreeWheelsLive,
} from "@pob4agents/analyzer";
import { APP_DIR_NAME, isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import { buildPoe2ProxyJewelTemplate, type Poe2BuildProfile } from "@pob4agents/solvers";
import {
  formatTreeInspectMarkdown,
  formatTreePruneMarkdown,
} from "../src/cli/commands/builds/tree_format.js";
import { formatTreePlanMarkdown } from "../src/cli/commands/builds/tree_plan_format.js";
import { handleTreeOptimizeRpc } from "../src/daemon/handlers/tree_optimize.js";
import { toCompatPruneRow } from "../src/daemon/handlers/tree_prune_live.js";
import type { DaemonRpcHost, DaemonSlotRecord } from "../src/daemon/types.js";
import { captureCli } from "./support/cli.js";

const LIVE_POE2_RANGER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

function resolveLiveEngineDir(): string {
  const envCandidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  const defaultCandidates: string[] = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      defaultCandidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    defaultCandidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME?.trim() ?? "";
    if (xdgData.length > 0) {
      defaultCandidates.push(path.join(xdgData, APP_DIR_NAME, "engine"));
    }
    defaultCandidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of [...envCandidates, ...defaultCandidates]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

describe("pob2 tree plan CLI formatting, redTextGate & lightweight hints", () => {
  it("registers pob2 tree plan in help output and formats all 4 tree plan sections cleanly", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-plan-cli-"));
    try {
      const helpRes = await captureCli(["tree", "--help"], {
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(helpRes.code, 0, helpRes.stderr);
      assert.ok(helpRes.stdout.includes("plan"), "tree --help must list plan subcommand");
      const planHelp = await captureCli(["help", "tree", "plan"], {
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(planHelp.code, 0, planHelp.stderr);
      assert.ok(planHelp.stdout.includes("--protect"), "help tree plan must list --protect");

      // Invalid --metric and --protect syntax fail fast on CLI with POE2-INVALID-ARGS exit 1!
      const badMetric = await captureCli(["tree", "plan", "--metric", "NotARealStat", "--json"], {
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(badMetric.code, 1);
      assert.ok(badMetric.stdout.includes("POE2-INVALID-ARGS"));
      for (const badProtect of ["0", "abc", ""]) {
        const badPlanProt = await captureCli(["tree", "plan", "--protect", badProtect, "--json"], {
          env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
        });
        assert.equal(badPlanProt.code, 1);
        assert.ok(badPlanProt.stdout.includes("POE2-INVALID-ARGS"));
        const badPruneProt = await captureCli(
          ["tree", "prune", "--protect", badProtect, "--json"],
          {
            env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
          },
        );
        assert.equal(badPruneProt.code, 1);
        assert.ok(badPruneProt.stdout.includes("POE2-INVALID-ARGS"));
      }

      const md = formatTreePlanMarkdown(
        {
          metric: "CombinedDPS",
          dpsKey: "CombinedDPS",
          baseDps: 100000,
          baseEhp: 40000,
          allocatedCount: 95,
          warnings: ["[RED-TEXT-GATE] 1 core red-text lines unconfirmed (gateKey=deadbeef)"],
          healthHints: {
            hasIssues: true,
            attributeDeficits: [{ attribute: "Dex", current: 63, required: 121, deficit: 58 }],
          },
          prune: {
            safeTotalCount: 12,
            protectedTotalCount: 9,
            safe: [
              {
                priorityTier: "low_roi_detour",
                label: "Endless Blizzard",
                nodeIds: [19955, 32763],
                includesEmptySocketIds: [32763],
                pointsFreed: 12,
                dpsPct: -0.86,
                ehpPct: 0,
                goldRespecCost: 121548,
              },
              {
                priorityTier: "dead_twig",
                label: "Safe Leaf",
                nodeIds: [42],
                pointsFreed: 1,
                dpsPct: 0,
                ehpPct: 0,
                goldRespecCost: 1000,
                parentProtectedCluster: {
                  rootNodeId: 40,
                  rootName: "Spirit Wheel",
                  pointsFreed: 12,
                  blockedBy: ["Dex deficit (63/121)"],
                },
              },
            ],
            protected: [
              {
                label: "Spirit Wheel",
                protectionTag: "[Defense/Spirit/Attr protected]",
              },
            ],
          },
          globalPassives: {
            scannedCount: 120,
            nearTotal: 12,
            midTotal: 20,
            farTotal: 300,
            near: [
              {
                nodeId: 102,
                name: "Deadly Precision",
                pathDist: 3,
                dpsPctPerPt: 6.0,
                ehpPctPerPt: 0.5,
                pathIds: [100, 101, 102],
              },
            ],
            mid: [],
            far: [
              {
                nodeId: 212,
                name: "Distant God Notable",
                pathDist: 13,
                advice: "Use pob2 instill lookup/rank or From Nothing.",
              },
            ],
          },
          wheels: {
            wheels: [
              {
                wheelId: "group_10_102",
                notableNames: ["Deadly Precision"],
                pointsNeeded: 3,
                dpsPct: 18,
                ehpPct: 2,
                gainPerPoint: 6,
                pathNodeIds: [100, 101, 102],
                postNotableSocketBonus: { tag: "[1.0 +1pt Bridge Socket]" },
              },
            ],
          },
          jewelSockets: {
            proxyTemplate: { summary: "[Proxy Benchmark] 4-mod Rare Emerald" },
            bestWheelScorePerPt: 6.0,
            sockets: [
              {
                socketNodeId: 32763,
                trafficLight: "green",
                travelCost: 0,
                dpsPct: 7.75,
                ehpPct: 2.97,
                pathDpsPct: 0,
                proxyDpsPct: 7.75,
                pathEhpPct: 0,
                proxyEhpPct: 2.97,
                scorePerPoint: 7.75,
                highTravelCostWarning: false,
                verdict: "Already allocated & empty (0 travel cost).",
              },
              {
                socketNodeId: 305,
                trafficLight: "red",
                travelCost: 6,
                dpsPct: 23.67,
                ehpPct: 2.97,
                pathDpsPct: 15.92,
                proxyDpsPct: 7.75,
                pathEhpPct: 0,
                proxyEhpPct: 2.97,
                scorePerPoint: 3.945,
                highTravelCostWarning: true,
                verdict: "[High Travel Cost Warning] 6 pts travel loses to wheels.",
              },
            ],
          },
        },
        "CombinedDPS",
      );

      assert.ok(md.includes("(a) Safe Prune & Waste Cleanup (2/12 safe, 1/9 protected)"));
      assert.ok(md.includes("includes empty socket #32763"));
      assert.ok(md.includes("leaf safe to drop; parent 12pt cluster (#40 Spirit Wheel) protected"));
      assert.ok(md.includes("... and 10 more safe candidate(s)"));
      assert.ok(md.includes("Attribute deficits: Dex 63/121 (-58)"));
      assert.ok(md.includes("(b) Global Core Passives"));
      assert.ok(md.includes("showing 1 of 300"));
      assert.ok(md.includes('pob2 data tree "<name>"'));
      assert.ok(md.includes("(c) Nearest High-ROI Wheels"));
      assert.ok(md.includes("(d) Jewel Socket ROI Traffic Light"));
      assert.ok(md.includes("DPS proxy +7.75%"));
      assert.ok(md.includes("DPS total +23.67% (path +15.92% + proxy +7.75%)"));
      assert.ok(md.includes("[RED-TEXT-GATE]"));
      assert.ok(md.includes("[Defense/Spirit/Attr protected]"));
      assert.ok(md.includes("do not path directly"));
      assert.ok(md.includes("[1.0 +1pt Bridge Socket]"));
      assert.ok(md.includes("[High Travel Cost Warning]"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  function makeTreePlanMockWorker(rpcCounts: Map<string, number>): AnalyzerWorker {
    const callImpl = async (method: string): Promise<Record<string, unknown>> => {
      rpcCounts.set(method, (rpcCounts.get(method) ?? 0) + 1);
      if (method === "get_tree_state") return { allocatedNodes: [1], overrides: {}, sockets: [] };
      if (method === "get_build_info") {
        return { level: 90, classId: 2, className: "Ranger", treeVersion: "1_0" };
      }
      if (method === "get_tree_topology") {
        return {
          game: "poe2",
          treeVersion: "1_0",
          nodeCount: 2,
          nodes: [
            {
              id: 1,
              name: "Start",
              type: "ClassStart",
              x: 0,
              y: 0,
              isJewelSocket: false,
              isKeystone: false,
              isNotable: false,
              isClassStart: true,
              isAscendancyStart: false,
              isAscendancy: false,
              group: 0,
              stats: [],
              neighbors: [2],
            },
            {
              id: 2,
              name: "Unallocated Small",
              type: "Normal",
              x: 10,
              y: 0,
              isJewelSocket: false,
              isKeystone: false,
              isNotable: false,
              isClassStart: false,
              isAscendancyStart: false,
              isAscendancy: false,
              group: 1,
              stats: [],
              neighbors: [1],
            },
          ],
        };
      }
      if (method === "eval_node_paths") {
        return {
          useFullDPS: false,
          baseStats: { CombinedDPS: 1000, TotalEHP: 5000 },
          results: [],
          evaluatedCount: 0,
          elapsedMs: 1,
        };
      }
      if (method === "node_power") return { report: [] };
      if (method === "list_items") return { slots: [], items: [] };
      if (method === "list_skills") return { mainSocketGroup: 1, groups: [] };
      if (method === "list_specs") return { activeSpec: 1, specs: [] };
      if (method === "get_weapon_set_state") return { activeWeaponSet: 1, nodeModes: {} };
      return {};
    };
    return {
      slotName: "main",
      lastGoodCode: null,
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 0,
      call: (method) => callImpl(method),
      callBatch: async (calls) => Promise.all(calls.map((c) => callImpl(c.method))),
      getCaps: () => ({ evalNodePaths: true, treeTopology: true }),
    };
  }

  it("enforces redTextGate warning and --red-text-ack acknowledgement on tree_optimize mode='plan'", async () => {
    const gateKey = "abc12345";
    const slotRec: DaemonSlotRecord = {
      slotName: "main",
      rev: 1,
      committedCode: null,
      sourceLabel: null,
      buildInfo: null,
      undoStack: [],
      redoStack: [],
      redTextGate: {
        rev: 1,
        summary: {
          required: true,
          coreCount: 1,
          gateKey,
        },
      },
    };
    const mockHost: DaemonRpcHost = {
      runtimeDir: os.tmpdir(),
      engineDir: "",
      assetsDir: undefined,
      dataDir: undefined,
      offline: true,
      getUpdateEngineDir: () => "",
      getEnv: () => ({}),
      getPlatform: () => process.platform,
      getBridgePool: () => null,
      hasLoadedSlot: () => true,
      requireLoadedSlot: () => slotRec,
      getSlotRecord: () => slotRec,
      ensureSlotRehydrated: async () => {},
      persistSlotsRecovery: () => {},
      loadIntoSlot: async () => ({}),
      runBridgeRpc: async () => ({}),
      registerRpcHandler: () => {},
    };

    const rpcCounts = new Map<string, number>();
    const runSlot = async <T extends object>(
      _host: DaemonRpcHost,
      _rawTarget: string | undefined,
      fn: (worker: AnalyzerWorker) => Promise<T>,
    ): Promise<Record<string, unknown>> => {
      const out = await fn(makeTreePlanMockWorker(rpcCounts));
      return Object.fromEntries(Object.entries(out));
    };

    // Unacknowledged tree plan and prune must fail closed with RED_TEXT_GATE_REQUIRED (exit 2).
    for (const mode of ["plan", "prune"] as const) {
      await assert.rejects(
        () => handleTreeOptimizeRpc(mockHost, { mode }, runSlot),
        (err: unknown) =>
          isRecord(err) &&
          err.code === "RED_TEXT_GATE_REQUIRED" &&
          err.exitCode === 2 &&
          isRecord(err.details) &&
          err.details.gateKey === gateKey,
      );
    }

    // Explicit --autonomous allows unattended optimization while keeping NEEDS-IN-GAME-CHECK warning.
    const autonomousPlan = await handleTreeOptimizeRpc(
      mockHost,
      { mode: "plan", autonomous: true },
      runSlot,
    );
    const warnsAuto = Array.isArray(autonomousPlan.warnings) ? autonomousPlan.warnings : [];
    assert.ok(
      warnsAuto.some(
        (w) =>
          typeof w === "string" &&
          w.includes("[RED-TEXT-GATE: AUTONOMOUS]") &&
          w.includes("NEEDS-IN-GAME-CHECK"),
      ),
      "autonomous tree plan must carry [RED-TEXT-GATE: AUTONOMOUS] warning",
    );
    // P3.2: pre-fetched treeState/items must avoid duplicate get_tree_state / list_items calls!
    assert.equal(rpcCounts.get("get_tree_state"), 1);
    assert.equal(rpcCounts.get("list_items"), 1);

    // Unified red-text gate line between `tree prune` and `tree plan` Markdown output under --autonomous.
    const autonomousPrune = await handleTreeOptimizeRpc(
      mockHost,
      { mode: "prune", autonomous: true },
      runSlot,
    );
    const planMdLines = formatTreePlanMarkdown(autonomousPlan, "CombinedDPS").split("\n");
    const pruneMdLines = formatTreePruneMarkdown(autonomousPrune, "CombinedDPS").split("\n");
    assert.equal(pruneMdLines[1], planMdLines[1]);
    assert.ok(pruneMdLines[1]?.startsWith("> [RED-TEXT-GATE: AUTONOMOUS]"));

    // Unknown --protect node IDs fail explicitly on both `plan` and `prune`; unallocated IDs warn.
    for (const mode of ["plan", "prune"] as const) {
      await assert.rejects(
        () =>
          handleTreeOptimizeRpc(
            mockHost,
            { mode, autonomous: true, protectedNodeIds: [999999] },
            runSlot,
          ),
        (err: unknown) =>
          err instanceof Error &&
          err.message.includes("999999") &&
          "code" in err &&
          err.code === "POE2-INVALID-ARGS",
      );
      const unallocRes = await handleTreeOptimizeRpc(
        mockHost,
        { mode, autonomous: true, protectedNodeIds: [2] },
        runSlot,
      );
      const unallocWarns = Array.isArray(unallocRes.warnings) ? unallocRes.warnings : [];
      assert.ok(
        unallocWarns.some((w) => typeof w === "string" && w.includes("[protect-unallocated]")),
        `${mode} must warn on valid unallocated --protect ID`,
      );
    }

    const acked = await handleTreeOptimizeRpc(
      mockHost,
      { mode: "plan", red_text_ack: gateKey, protectedNodeIds: [1] },
      runSlot,
    );
    const warnsAcked = Array.isArray(acked.warnings) ? acked.warnings : [];
    assert.ok(
      !warnsAcked.some((w) => typeof w === "string" && w.includes("[RED-TEXT-GATE")),
      "acknowledged tree plan must clear [RED-TEXT-GATE] warning",
    );
  });

  it("renders all rows produced under --limit in section (b) without hardcoded 5-row truncation", () => {
    const sevenNear = Array.from({ length: 7 }, (_, idx) => ({
      nodeId: 100 + idx,
      name: `NearNotable_${idx + 1}`,
      pathDist: 2,
      dpsPctPerPt: 5 - idx * 0.2,
      ehpPctPerPt: 0.4,
      pathIds: [10, 100 + idx],
    }));
    const md = formatTreePlanMarkdown(
      {
        metric: "CombinedDPS",
        dpsKey: "CombinedDPS",
        baseDps: 50000,
        baseEhp: 20000,
        allocatedCount: 80,
        globalPassives: {
          scannedCount: 200,
          nearTotal: 10,
          midTotal: 0,
          farTotal: 0,
          near: sevenNear,
          mid: [],
          far: [],
        },
      },
      "CombinedDPS",
    );
    assert.ok(md.includes("(showing 7 of 10)"));
    assert.ok(md.includes("NearNotable_7 (#106"));
    assert.ok(md.includes("... and 3 more"));
  });

  it("computes concrete metric prune loss from EnergyShield delta rather than DPS delta", () => {
    const esRow = toCompatPruneRow(
      {
        key: "rm:50",
        anchorNodeId: 50,
        label: "ES Leaf",
        kind: "leaf",
        nodeIds: [50],
        notableNames: [],
        includesEmptySocketIds: [],
        includesOccupiedSocketIds: [],
        pointsFreed: 1,
        goldRespecCost: 1000,
        dpsKey: "CombinedDPS",
        dpsDelta: 0,
        dpsPct: 0,
        dpsPctPerPt: 0,
        ehpDelta: -400,
        ehpPct: -1,
        ehpPctPerPt: -1,
        spiritUnreservedDelta: 0,
        priorityTier: "low_impact",
        guardrails: { safe: true, violations: [], protectionReasons: [] },
      },
      "EnergyShield",
      { CombinedDPS: 10000, TotalEHP: 40000, EnergyShield: 2000 },
      { CombinedDPS: 10000, TotalEHP: 39600, EnergyShield: 1750 },
    );
    assert.equal(esRow.metricLoss, 250);
    assert.equal(esRow.lossPerPoint, 250);
  });

  it("renders lightweight 1-2 line tree health hints in tree inspect Markdown only when issues exist", () => {
    const cleanMd = formatTreeInspectMarkdown({
      className: "Ranger",
      ascendClassName: "Deadeye",
      allocatedCount: 50,
      points: { used: 50, usedMax: 50 },
    });
    assert.ok(!cleanMd.includes("pob2 tree plan"));

    const dirtyMd = formatTreeInspectMarkdown({
      className: "Ranger",
      ascendClassName: "Deadeye",
      allocatedCount: 50,
      points: { used: 48, usedMax: 50 },
      treeHealthHints: {
        hasIssues: true,
        summaryLines: [
          "- Tree health cue: 2 unallocated passive points; 1 allocated empty jewel socket (#20).",
          "- Next step: run `pob2 tree plan` for safe prune cleanup, distance-tiered notables, wheel ROI, and jewel socket traffic light.",
        ],
      },
    });
    assert.ok(dirtyMd.includes("Tree health cue:"));
    assert.ok(dirtyMd.includes("pob2 tree plan"));
  });

  it("discloses evaluated vs enumerated branch counts in prune and plan Markdown only when capped", () => {
    const cappedPlanMd = formatTreePlanMarkdown(
      {
        metric: "CombinedDPS",
        dpsKey: "CombinedDPS",
        baseDps: 50000,
        baseEhp: 20000,
        allocatedCount: 100,
        prune: {
          evaluatedBranches: 128,
          totalEnumeratedBranches: 150,
          safeTotalCount: 12,
          protectedTotalCount: 116,
          safe: [],
          protected: [],
        },
      },
      "CombinedDPS",
    );
    assert.ok(
      cappedPlanMd.includes(
        "(a) Safe Prune & Waste Cleanup (0/12 safe, 0/116 protected; evaluated 128/150 branches)",
      ),
    );

    const uncappedPlanMd = formatTreePlanMarkdown(
      {
        metric: "CombinedDPS",
        dpsKey: "CombinedDPS",
        baseDps: 50000,
        baseEhp: 20000,
        allocatedCount: 100,
        prune: {
          evaluatedBranches: 70,
          totalEnumeratedBranches: 70,
          safeTotalCount: 5,
          protectedTotalCount: 65,
          safe: [],
          protected: [],
        },
      },
      "CombinedDPS",
    );
    assert.ok(!uncappedPlanMd.includes("evaluated 70/70"));

    const cappedPruneMd = formatTreePruneMarkdown(
      {
        metric: "CombinedDPS",
        evaluatedBranches: 128,
        totalEnumeratedBranches: 150,
        safeTotalCount: 12,
        safeCandidates: [],
      },
      "CombinedDPS",
    );
    assert.ok(cappedPruneMd.includes("; evaluated 128/150 branches)"));
  });

  it("includes #nodeId in pob2 data tree Markdown output while keeping --json schema unchanged", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-data-tree-md-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      const jsonRes = await captureCli(["data", "tree", "Acceleration", "--json"], { env });
      assert.equal(jsonRes.code, 0, jsonRes.stdout + jsonRes.stderr);
      const parsed: unknown = JSON.parse(jsonRes.stdout);
      assert.ok(
        typeof parsed === "object" &&
          parsed !== null &&
          "ok" in parsed &&
          parsed.ok === true &&
          "items" in parsed &&
          Array.isArray(parsed.items),
      );
      const first: unknown = parsed.items[0];
      assert.ok(typeof first === "object" && first !== null && "nodeId" in first);
      const expectedId = Number(first.nodeId);
      assert.ok(Number.isSafeInteger(expectedId) && expectedId > 0);

      const mdRes = await captureCli(["data", "tree", "Acceleration"], { env });
      assert.equal(mdRes.code, 0, mdRes.stdout + mdRes.stderr);
      assert.ok(
        mdRes.stdout.includes(`**Acceleration** (#${expectedId})`),
        `expected Markdown line to include #${expectedId}, got:\n${mdRes.stdout}`,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps live prune totals invariant across --limit values above legacy eval cap", async () => {
    const slotRec: DaemonSlotRecord = {
      slotName: "main",
      rev: 1,
      committedCode: null,
      sourceLabel: null,
      buildInfo: null,
      undoStack: [],
      redoStack: [],
    };
    const mockHost: DaemonRpcHost = {
      runtimeDir: os.tmpdir(),
      engineDir: "",
      assetsDir: undefined,
      dataDir: undefined,
      offline: true,
      getUpdateEngineDir: () => "",
      getEnv: () => ({}),
      getPlatform: () => process.platform,
      getBridgePool: () => null,
      hasLoadedSlot: () => true,
      requireLoadedSlot: () => slotRec,
      getSlotRecord: () => slotRec,
      ensureSlotRehydrated: async () => {},
      persistSlotsRecovery: () => {},
      loadIntoSlot: async () => ({}),
      runBridgeRpc: async () => ({}),
      registerRpcHandler: () => {},
    };

    const twigCount = 60;
    const allocatedNodes = [1, 2, ...Array.from({ length: twigCount }, (_, i) => 100 + i)];
    const hubNeighbors = [1, ...Array.from({ length: twigCount }, (_, i) => 100 + i)];
    const nodes = [
      {
        id: 1,
        name: "Start",
        type: "ClassStart",
        x: 0,
        y: 0,
        isJewelSocket: false,
        isKeystone: false,
        isNotable: false,
        isClassStart: true,
        isAscendancyStart: false,
        isAscendancy: false,
        group: 0,
        stats: [],
        neighbors: [2],
      },
      {
        id: 2,
        name: "Hub",
        type: "Normal",
        x: 10,
        y: 0,
        isJewelSocket: false,
        isKeystone: false,
        isNotable: false,
        isClassStart: false,
        isAscendancyStart: false,
        isAscendancy: false,
        group: 1,
        stats: [],
        neighbors: hubNeighbors,
      },
      ...Array.from({ length: twigCount }, (_, i) => ({
        id: 100 + i,
        name: `Leaf_${i}`,
        type: "Normal",
        x: 20 + i,
        y: 0,
        isJewelSocket: false,
        isKeystone: false,
        isNotable: false,
        isClassStart: false,
        isAscendancyStart: false,
        isAscendancy: false,
        group: 100 + i,
        stats: [],
        neighbors: [2],
      })),
    ];
    const baseStats = { CombinedDPS: 10_000, TotalEHP: 40_000, Life: 2000 };

    const runSlot = async <T extends object>(
      _host: DaemonRpcHost,
      _rawTarget: string | undefined,
      fn: (worker: AnalyzerWorker) => Promise<T>,
    ): Promise<Record<string, unknown>> => {
      const callImpl = async (
        method: string,
        params: Readonly<Record<string, unknown>> = {},
      ): Promise<Record<string, unknown>> => {
        if (method === "get_tree_state") return { allocatedNodes, overrides: {}, sockets: [] };
        if (method === "get_build_info") {
          return { level: 90, classId: 2, className: "Ranger", treeVersion: "1_0" };
        }
        if (method === "get_tree_topology") {
          return { game: "poe2", treeVersion: "1_0", nodeCount: nodes.length, nodes };
        }
        if (method === "list_items") return { slots: [], items: [] };
        if (method === "list_specs") return { activeSpec: 1, specs: [] };
        if (method === "get_weapon_set_state") return { activeWeaponSet: 1, nodeModes: {} };
        if (method === "red_text_probe") {
          return { ok: true, items: [], skills: [], passives: [], customMods: [] };
        }
        if (method === "eval_node_paths") {
          const rawCands = Array.isArray(params.candidates) ? params.candidates : [];
          const results = rawCands.flatMap((c: unknown) => {
            if (typeof c !== "object" || c === null || !("key" in c)) return [];
            const key = String(c.key);
            return [{ key, mode: "remove", nodeCount: 1, outputStats: baseStats, deltas: {} }];
          });
          return {
            useFullDPS: false,
            baseStats,
            results,
            evaluatedCount: results.length,
            elapsedMs: 1,
          };
        }
        return {};
      };
      const worker: AnalyzerWorker = {
        slotName: "main",
        lastGoodCode: null,
        hasLoadedBuild: true,
        isAlive: () => true,
        getGeneration: () => 1,
        getRequestCount: () => 0,
        call: (method, params) => callImpl(method, params ?? {}),
        callBatch: async (calls) =>
          Promise.all(calls.map((c) => callImpl(c.method, c.params ?? {}))),
        getCaps: () => ({ evalNodePaths: true, treeTopology: true }),
      };
      const out = await fn(worker);
      return Object.fromEntries(Object.entries(out));
    };

    const lim8 = await handleTreeOptimizeRpc(mockHost, { mode: "prune", limit: 8 }, runSlot);
    const lim30 = await handleTreeOptimizeRpc(mockHost, { mode: "prune", limit: 30 }, runSlot);
    assert.equal(lim8.safeTotalCount, twigCount);
    assert.equal(lim30.safeTotalCount, twigCount);
    assert.equal(lim8.evaluatedBranches, twigCount);
    assert.equal(lim30.evaluatedBranches, twigCount);
    assert.equal(lim8.totalEnumeratedBranches, twigCount);
    assert.equal(lim30.totalEnumeratedBranches, twigCount);
    assert.equal(lim8.safeCount, 8);
    assert.equal(lim30.safeCount, 30);
  });
});

describe("live PoB2 engine tree plan, rank-wheels & proxy jewel mod verification", () => {
  const engineDir = resolveLiveEngineDir();

  it("parses all 6 PoE2 Rare Jewel proxy templates with zero unparsed lines and runs full buildTreePlan + rankTreeWheelsLive", {
    skip: engineDir.length === 0 ? "POB2_ENGINE_DIR not configured" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-plan-live-"));
    const client = new BridgeClient({ engineDir, runtimeDir, slotName: "tree_plan_live" });
    try {
      const started = await client.start();
      assert.equal(started.ok, true);
      await client.call(
        "import_code",
        { code: xmlToShareCode(LIVE_POE2_RANGER_XML), mode: "replace" },
        35_000,
      );

      const profiles: readonly Poe2BuildProfile[] = [
        {
          isEsPrimary: true,
          isCi: false,
          isEvasionPrimary: false,
          isArmourPrimary: false,
          isBlockBuild: false,
          isAttack: false,
          isSpell: true,
          isMinion: false,
          isCrit: true,
          isDot: false,
          primaryDamageType: "lightning",
        },
        {
          isEsPrimary: true,
          isCi: true,
          isEvasionPrimary: false,
          isArmourPrimary: false,
          isBlockBuild: false,
          isAttack: false,
          isSpell: true,
          isMinion: false,
          isCrit: false,
          isDot: false,
          primaryDamageType: "chaos",
        },
        {
          isEsPrimary: false,
          isCi: false,
          isEvasionPrimary: true,
          isArmourPrimary: false,
          isBlockBuild: false,
          isAttack: true,
          isSpell: false,
          isMinion: false,
          isCrit: true,
          isDot: false,
          primaryDamageType: "lightning",
        },
        {
          isEsPrimary: false,
          isCi: false,
          isEvasionPrimary: true,
          isArmourPrimary: false,
          isBlockBuild: false,
          isAttack: true,
          isSpell: false,
          isMinion: false,
          isCrit: false,
          isDot: false,
          primaryDamageType: "fire",
        },
        {
          isEsPrimary: false,
          isCi: false,
          isEvasionPrimary: false,
          isArmourPrimary: true,
          isBlockBuild: true,
          isAttack: true,
          isSpell: false,
          isMinion: false,
          isCrit: false,
          isDot: true,
          primaryDamageType: "physical",
        },
        {
          isEsPrimary: true,
          isCi: false,
          isEvasionPrimary: false,
          isArmourPrimary: false,
          isBlockBuild: false,
          isAttack: false,
          isSpell: false,
          isMinion: true,
          isCrit: true,
          isDot: false,
          primaryDamageType: "fire",
        },
      ];

      const proxyEval = await client.evalNodePaths({
        candidates: profiles.map((p, idx) => ({
          key: `tpl_${idx}`,
          mode: "add",
          nodeIds: [],
          extraModLines: buildPoe2ProxyJewelTemplate(p).modLines,
        })),
      });
      assert.equal(proxyEval.evaluatedCount, profiles.length);
      for (const row of proxyEval.results) {
        assert.equal(
          row.error,
          undefined,
          `proxy template ${row.key} failed: ${String(row.error)}`,
        );
        assert.equal(
          row.unparsedExtraModLines,
          undefined,
          `proxy template ${row.key} had unparsed mod lines: ${JSON.stringify(row.unparsedExtraModLines)}`,
        );
      }
      // Verify attack crit template produces real positive CombinedDPS delta on the Ranger build.
      const atkCrit = proxyEval.results.find((r) => r.key === "tpl_2");
      assert.ok((ownValue(atkCrit?.deltas ?? {}, "CombinedDPS") ?? 0) > 0);

      const codeBefore = (await client.call("export_code", {})).code;
      const worker = createBridgeClientWorkerAdapter(client, { engineDir });

      const wheelRes = await rankTreeWheelsLive(worker, {
        metric: "CombinedDPS",
        maxPoints: 12,
        limit: 5,
      });
      assert.equal(wheelRes.ok, true);
      assert.ok(wheelRes.wheels.length > 0, "expected real live ranked wheels");

      const planRes = await buildTreePlan(worker, {
        metric: "CombinedDPS",
        maxPoints: 12,
        limit: 5,
      });
      assert.equal(planRes.ok, true);
      assert.ok(planRes.baseDps > 0);
      assert.ok(planRes.globalPassives.scannedCount > 0);
      assert.ok(planRes.wheels.wheels.length > 0);
      assert.equal(planRes.jewelSockets.proxyTemplate.proxyBenchmark, true);

      const codeAfter = (await client.call("export_code", {})).code;
      assert.equal(
        codeAfter,
        codeBefore,
        "buildTreePlan + rankTreeWheelsLive must leave zero residue",
      );
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
