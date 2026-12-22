// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  buildTreePlan,
  detectSocketOccupancyFromItems,
  evaluatePruneBranchesLive,
  preparePruneBranchInventory,
  type RuntimeTreeTopology,
  topologyToTreeGraph,
} from "@pob4agents/analyzer";
import { isRecord, readStringOr } from "@pob4agents/core";

function buildWeaponSetPruneFixture(opts: {
  readonly activeWeaponSet: 1 | 2;
  readonly nodeModes: Readonly<Record<string, number>>;
  readonly includeWsOnTreeState?: boolean;
  readonly weaponSetBehavior?: "normal" | "throw" | "missing_node_modes";
}) {
  const makeNode = (
    nodeId: number,
    name: string,
    kind: "start" | "small" | "notable",
    neighbors: readonly number[],
    groupId: number,
  ) => ({
    nodeId,
    name,
    x: nodeId * 10,
    y: 10,
    isJewelSocket: false,
    isKeystone: false,
    isNotable: kind === "notable",
    isSmall: kind === "small",
    isClassStart: kind === "start",
    isAscendancyStart: false,
    isAscendancy: false,
    groupId,
    stats: [],
    neighbors,
  });

  // Tree shape:
  //   1 (Start, shared) -- 2 (Shared Hub)
  //     |-- 10 (Shared Bridge) -- 20 (Blade Flurry entry, WS2) -- 21 (Blade Flurry notable, WS2)
  //     |-- 30 (WS1 Redundant Twig, WS1)
  //     |-- 40 (Shared Dead Twig, shared)
  //     |-- 50 (WS3 Exclusive Twig, WS3)
  const nodes = new Map([
    [1, makeNode(1, "Warrior Start", "start", [2], 1)],
    [2, makeNode(2, "Shared Hub", "small", [1, 10, 30, 40, 50], 2)],
    [10, makeNode(10, "Shared Approach", "small", [2, 20], 10)],
    [20, makeNode(20, "Blade Flurry Small", "small", [10, 21], 20)],
    [21, makeNode(21, "Blade Flurry", "notable", [20], 20)],
    [30, makeNode(30, "Redundant WS1 Twig", "small", [2], 30)],
    [40, makeNode(40, "Shared Dead Twig", "small", [2], 40)],
    [50, makeNode(50, "Master At Arms WS3 Twig", "small", [2], 50)],
  ]);

  const topology: RuntimeTreeTopology = {
    source: "injected",
    treeVersion: "1_0",
    nodes,
    jewelSockets: [],
    keystones: [],
    classStartNodeIds: [1],
  };
  const graph = topologyToTreeGraph(topology, [1000]).graph;
  const allocatedNodes = [1, 2, 10, 20, 21, 30, 40, 50];
  const baseStats = { CombinedDPS: 200_000, TotalEHP: 60_000 };
  const weaponSetState = {
    activeWeaponSet: opts.activeWeaponSet,
    useSecondWeaponSet: opts.activeWeaponSet === 2,
    nodeModes: opts.nodeModes,
  };

  const evaluatedKeys: string[] = [];
  const worker: AnalyzerWorker = {
    slotName: "main",
    lastGoodCode: "",
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => 0,
    getCaps: () => ({ evalNodePaths: true, evalUnallocatedNotables: true }),
    async call(method: string, params: Readonly<Record<string, unknown>> = {}) {
      if (method === "get_tree_state") {
        return { allocatedNodes, overrides: {}, sockets: [] };
      }
      if (method === "get_weapon_set_state") {
        if (opts.weaponSetBehavior === "throw") {
          throw new Error("get_weapon_set_state RPC timeout");
        }
        if (opts.weaponSetBehavior === "missing_node_modes") {
          return { activeWeaponSet: opts.activeWeaponSet };
        }
        return weaponSetState;
      }
      if (method === "get_build_info") {
        return {
          level: 94,
          classId: 6,
          className: "Warrior",
          ascendClassName: "Titan",
          treeVersion: "1_0",
          points: { used: 8, usedMax: 123 },
        };
      }
      if (method === "list_items") {
        return { slots: [], items: [], itemSets: [], activeItemSetId: 1 };
      }
      if (method === "list_skills") {
        return { mainSocketGroup: 1, groups: [] };
      }
      if (method === "list_specs") {
        return { activeSpec: 1, specs: [] };
      }
      if (method === "node_power") {
        return { report: [] };
      }
      if (method === "red_text_probe") {
        return { items: [], passives: [] };
      }
      if (method === "eval_node_paths") {
        const rawCands = Array.isArray(params.candidates) ? params.candidates : [];
        return {
          baseStats,
          useFullDPS: false,
          evaluatedCount: rawCands.length,
          elapsedMs: 1,
          results: rawCands.map((c) => {
            const key = isRecord(c) ? readStringOr(c, "key") : "";
            const nodeIds =
              isRecord(c) && Array.isArray(c.nodeIds)
                ? c.nodeIds.filter((n): n is number => typeof n === "number")
                : [];
            evaluatedKeys.push(key);
            return {
              key,
              mode: "remove",
              nodeCount: nodeIds.length,
              outputStats: baseStats,
              deltas: {},
            };
          }),
        };
      }
      return {};
    },
  };

  return { topology, graph, allocatedNodes, weaponSetState, worker, evaluatedKeys };
}

describe("prune_pipeline SSOT inactive Weapon Set protection guardrail", () => {
  it("protects WS2-only and WS3-only wheels (and their shared approach bridge) under active WS1 while pruning truly redundant WS1 and shared twigs", async () => {
    const fixture = buildWeaponSetPruneFixture({
      activeWeaponSet: 1,
      nodeModes: {
        "1": 0,
        "2": 0,
        "10": 0,
        "20": 2,
        "21": 2,
        "30": 1,
        "40": 0,
        "50": 3,
      },
    });

    const plan = await buildTreePlan(fixture.worker, {
      topologyOverride: fixture.topology,
      graphOverride: fixture.graph,
    });

    const safeKeys = new Set(plan.prune.safe.map((b) => b.key));
    assert.ok(safeKeys.has("rm:30"), "Truly redundant active WS1 twig MUST remain prunable");
    assert.ok(safeKeys.has("rm:40"), "Truly redundant shared dead twig MUST remain prunable");

    // No safe branch may contain ANY WS2-only (20, 21) or WS3-only (50) node
    for (const br of plan.prune.safe) {
      for (const forbidden of [20, 21, 50]) {
        assert.equal(
          br.nodeIds.includes(forbidden),
          false,
          `Inactive WS node #${forbidden} leaked into safe prune branch ${br.key}`,
        );
      }
    }

    // Protected list MUST include Blade Flurry WS2 wheel with explicit weapon_set protection reason
    const ws2Protected = plan.prune.protected.find((b) => b.key === "rm:20,21");
    assert.ok(ws2Protected !== undefined, "Expected WS2 Blade Flurry branch in protected list");
    assert.equal(ws2Protected.guardrails.safe, false);
    assert.ok(ws2Protected.guardrails.protectionReasons.includes("weapon_set"));
    assert.ok(
      ws2Protected.guardrails.violations.some(
        (v) => v.includes("WS2-only") && v.includes("WS1 is active"),
      ),
      JSON.stringify(ws2Protected.guardrails.violations),
    );
    assert.ok(ws2Protected.guardrails.protectionTag?.includes("[Weapon Set protected]"));

    // Shared approach node 10 whose removal closure disconnects WS2 nodes [10, 20, 21] MUST also be protected
    const bridgeProtected = plan.prune.protected.find(
      (b) => b.nodeIds.includes(10) && b.nodeIds.includes(20) && b.nodeIds.includes(21),
    );
    assert.ok(bridgeProtected !== undefined, "Expected shared bridge to WS2 wheel to be protected");
    assert.ok(bridgeProtected.guardrails.protectionReasons.includes("weapon_set"));

    // Inactive WS branches must not waste live eval_node_paths budget
    assert.equal(
      fixture.evaluatedKeys.some((k) => k.includes("20") || k.includes("21") || k.includes("50")),
      false,
      `Inactive WS branches should bypass eval_node_paths, got ${JSON.stringify(fixture.evaluatedKeys)}`,
    );
  });

  it("symmetrically protects WS1-only nodes under active WS2 while pruning redundant WS2 nodes, even when inventory omits weaponSetState", async () => {
    const fixture = buildWeaponSetPruneFixture({
      activeWeaponSet: 2,
      nodeModes: {
        "1": 0,
        "2": 0,
        "10": 0,
        "20": 2,
        "21": 2,
        "30": 1,
        "40": 0,
        "50": 3,
      },
    });

    const socketOcc = detectSocketOccupancyFromItems(
      null,
      fixture.topology,
      fixture.allocatedNodes,
    );
    // Deliberately omit weaponSetState on treeState to test evaluatePruneBranchesLive fallback RPC
    const inv = preparePruneBranchInventory({
      graph: fixture.graph,
      treeState: { allocatedNodes: fixture.allocatedNodes },
      characterLevel: 94,
      socketOcc,
      maxClusterSize: 10,
    });
    const res = await evaluatePruneBranchesLive(fixture.worker, {
      graph: fixture.graph,
      inventory: inv,
      socketOcc,
      limit: 10,
    });

    const safeKeys = new Set(res.pruneRanked.safe.map((b) => b.key));
    assert.equal(
      safeKeys.has("rm:30"),
      false,
      "WS1-only node MUST be protected while WS2 is active",
    );
    assert.equal(
      safeKeys.has("rm:50"),
      false,
      "WS3-only node MUST be protected while WS2 is active",
    );
    assert.ok(
      res.pruneRanked.safe.some((b) => b.nodeIds.includes(21)),
      "Active WS2 redundant wheel MUST remain prunable while WS2 is active",
    );
    const ws1Prot = res.pruneRanked.protected.find((b) => b.key === "rm:30");
    assert.ok(ws1Prot !== undefined);
    assert.ok(ws1Prot.guardrails.protectionReasons.includes("weapon_set"));
    assert.ok(
      ws1Prot.guardrails.violations.some(
        (v) => v.includes("WS1-only") && v.includes("WS2 is active"),
      ),
    );
  });

  it("fails closed with weaponSetProtectionDegraded=true and warning when get_weapon_set_state throws", async () => {
    const fixture = buildWeaponSetPruneFixture({
      activeWeaponSet: 1,
      nodeModes: {},
      weaponSetBehavior: "throw",
    });

    const socketOcc = detectSocketOccupancyFromItems(
      null,
      fixture.topology,
      fixture.allocatedNodes,
    );
    const inv = preparePruneBranchInventory({
      graph: fixture.graph,
      treeState: { allocatedNodes: fixture.allocatedNodes },
      characterLevel: 94,
      socketOcc,
      maxClusterSize: 10,
    });
    const res = await evaluatePruneBranchesLive(fixture.worker, {
      graph: fixture.graph,
      inventory: inv,
      socketOcc,
      limit: 10,
    });

    assert.equal(res.weaponSetProtectionDegraded, true);
    assert.ok(
      res.pruneWarnings.some((w) => w.includes("[weapon-set-prune-degraded]")),
      JSON.stringify(res.pruneWarnings),
    );
    assert.equal(
      res.pruneRanked.safe.length,
      0,
      "Fail-closed: no unverified branches may be surfaced in safe when WS RPC throws",
    );
    assert.ok(res.pruneRanked.protected.length > 0);
    for (const br of res.pruneRanked.protected) {
      assert.equal(br.guardrails.safe, false);
      assert.ok(br.guardrails.protectionReasons.includes("weapon_set"));
    }

    const plan = await buildTreePlan(fixture.worker, {
      topologyOverride: fixture.topology,
      graphOverride: fixture.graph,
    });
    assert.equal(plan.prune.weaponSetProtectionDegraded, true);
    assert.equal(plan.prune.safe.length, 0);
    assert.ok((plan.warnings ?? []).some((w) => w.includes("[weapon-set-prune-degraded]")));
  });

  it("fails closed with weaponSetProtectionDegraded=true when get_weapon_set_state returns payload without nodeModes", async () => {
    const fixture = buildWeaponSetPruneFixture({
      activeWeaponSet: 1,
      nodeModes: {},
      weaponSetBehavior: "missing_node_modes",
    });

    const socketOcc = detectSocketOccupancyFromItems(
      null,
      fixture.topology,
      fixture.allocatedNodes,
    );
    const inv = preparePruneBranchInventory({
      graph: fixture.graph,
      treeState: { allocatedNodes: fixture.allocatedNodes },
      characterLevel: 94,
      socketOcc,
      maxClusterSize: 10,
    });
    const res = await evaluatePruneBranchesLive(fixture.worker, {
      graph: fixture.graph,
      inventory: inv,
      socketOcc,
      limit: 10,
    });

    assert.equal(res.weaponSetProtectionDegraded, true);
    assert.ok(
      res.pruneWarnings.some(
        (w) => w.includes("[weapon-set-prune-degraded]") && w.includes("without nodeModes"),
      ),
      JSON.stringify(res.pruneWarnings),
    );
    assert.equal(res.pruneRanked.safe.length, 0);
    assert.ok(res.pruneRanked.protected.length > 0);
    for (const br of res.pruneRanked.protected) {
      assert.equal(br.guardrails.safe, false);
      assert.ok(br.guardrails.protectionReasons.includes("weapon_set"));
    }
  });

  it("stays non-degraded and allows normal pruning when get_weapon_set_state returns valid empty nodeModes: {}", async () => {
    const fixture = buildWeaponSetPruneFixture({
      activeWeaponSet: 1,
      nodeModes: {},
    });

    const plan = await buildTreePlan(fixture.worker, {
      topologyOverride: fixture.topology,
      graphOverride: fixture.graph,
    });

    assert.equal(plan.prune.weaponSetProtectionDegraded, undefined);
    assert.equal(
      (plan.warnings ?? []).some((w) => w.includes("[weapon-set-prune-degraded]")),
      false,
    );
    assert.ok(plan.prune.safe.length > 0, "Valid empty nodeModes: {} must allow normal pruning");
    assert.equal(plan.prune.protected.length, 0);
    assert.ok(
      plan.prune.safe.some((b) => b.nodeIds.includes(30)),
      "Node 30 must be included in safe prune branches when nodeModes is {}",
    );
    assert.ok(
      plan.prune.safe.some((b) => b.nodeIds.includes(40)),
      "Node 40 must be included in safe prune branches when nodeModes is {}",
    );
  });
});
