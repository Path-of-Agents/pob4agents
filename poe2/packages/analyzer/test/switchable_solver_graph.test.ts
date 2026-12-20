// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createTransportWorkerAdapter,
  discoverRuntimeTreeTopology,
  loadOfflineRoutingTree,
  parseTreeTopologyFromLua,
  resolveAllocatedTreeHighlights,
  resolveOfflineGraphForClass,
  topologyToTreeGraph,
} from "@pob4agents/analyzer";
import { type BridgeTransport, ok } from "@pob4agents/core";
import { loadBundledOrEngineTreeLua } from "@pob4agents/lua-bridge";
import { pruneNodes, rankWheels } from "@pob4agents/solvers";
import { createStatefulMockBridge } from "./mock_bridge.js";

describe("@pob4agents/analyzer switchable offline solver graph (real tree_1_0.lua.gz)", () => {
  const routingTree = loadOfflineRoutingTree({ preferBundled: true });

  it("specializes Duelist vs Mercenary starting nodes (#59915, #2455, #44605, #41210) in offline solver graph", () => {
    const duelistGraph = resolveOfflineGraphForClass(routingTree, { className: "Duelist" });
    const mercGraph = resolveOfflineGraphForClass(routingTree, { className: "Mercenary" });

    assert.equal(duelistGraph.nodes.get(59915)?.name, "Attack Damage");
    assert.deepEqual(duelistGraph.nodes.get(59915)?.stats, ["10% increased Attack Damage"]);
    assert.equal(duelistGraph.nodes.get(2455)?.name, "Attack Damage");
    assert.deepEqual(duelistGraph.nodes.get(2455)?.stats, ["8% increased Attack Damage"]);
    assert.equal(duelistGraph.nodes.get(44605)?.name, "Guts and Glory");
    assert.ok(duelistGraph.nodes.get(44605)?.stats.includes("15% increased Attack Damage"));
    assert.equal(duelistGraph.nodes.get(41210)?.name, "Armed to the Teeth");
    assert.ok(duelistGraph.nodes.get(41210)?.stats.includes("15% increased Melee Damage"));

    assert.equal(mercGraph.nodes.get(59915)?.name, "Projectile Damage");
    assert.deepEqual(mercGraph.nodes.get(59915)?.stats, ["10% increased Projectile Damage"]);
    assert.equal(mercGraph.nodes.get(2455)?.name, "Projectile Damage");
    assert.deepEqual(mercGraph.nodes.get(2455)?.stats, ["8% increased Projectile Damage"]);
    assert.equal(mercGraph.nodes.get(44605)?.name, "Remorseless");
    assert.ok(mercGraph.nodes.get(44605)?.stats.includes("15% increased Projectile Damage"));
    assert.equal(mercGraph.nodes.get(41210)?.name, "Ricochet");
    assert.ok(mercGraph.nodes.get(41210)?.stats.includes("15% increased Projectile Damage"));

    // Shared ClassStart metadata stays intact on topology nodes.
    assert.deepEqual([...(routingTree.topology.nodes.get(50986)?.classStartFor ?? [])].sort(), [
      "Duelist",
      "Mercenary",
    ]);
  });

  it("specializes Shadow/Monk, Witch/Sorceress, and Abyssal Lich ascendancy nodes", () => {
    const shadowGraph = resolveOfflineGraphForClass(routingTree, { className: "Shadow" });
    const monkGraph = resolveOfflineGraphForClass(routingTree, { className: "Monk" });
    assert.equal(shadowGraph.nodes.get(7344)?.name, "Reaping");
    assert.equal(monkGraph.nodes.get(7344)?.name, "Life from Death");

    const witchGraph = resolveOfflineGraphForClass(routingTree, { className: "Witch" });
    const sorcGraph = resolveOfflineGraphForClass(routingTree, { className: "Sorceress" });
    assert.equal(witchGraph.nodes.get(3823)?.name, "Power of the Dead");
    assert.equal(sorcGraph.nodes.get(3823)?.name, "Elemental Force");

    const abyssalGraph = resolveOfflineGraphForClass(routingTree, {
      className: "Witch",
      ascendClassName: "Abyssal Lich",
    });
    const lichGraph = resolveOfflineGraphForClass(routingTree, {
      className: "Witch",
      ascendClassName: "Lich",
    });
    assert.equal(abyssalGraph.nodes.get(2516)?.name, "Steward of Kulemak");
    assert.equal(abyssalGraph.nodes.get(2516)?.ascendancyName, "Abyssal Lich");
    assert.equal(abyssalGraph.nodes.get(2877)?.name, "Unwilling Offering");
    assert.equal(abyssalGraph.nodes.get(59)?.name, "Incessant Cacophony");
    assert.equal(abyssalGraph.nodes.get(59)?.ascendancyName, "Abyssal Lich");

    assert.equal(lichGraph.nodes.get(2516)?.name, "Price of Power");
    assert.equal(lichGraph.nodes.get(2516)?.ascendancyName, "Lich");
  });

  it("exposes class-accurate notable names through rankWheels and pruneNodes solvers", () => {
    const duelistGraph = resolveOfflineGraphForClass(routingTree, { className: "Duelist" });
    const mercGraph = resolveOfflineGraphForClass(routingTree, { className: "Mercenary" });

    const duelistWheels = rankWheels({
      graph: duelistGraph,
      allocatedIds: [50986, 59915],
      metricName: "CombinedDPS",
      nodeMetricGain: new Map([[44605, 250]]),
      maxPointsNeeded: 8,
      limit: 10,
    });
    const duelistHit = duelistWheels.find((w) => w.notableIds.includes(44605));
    assert.ok(duelistHit !== undefined, "expected wheel containing #44605 for Duelist");
    assert.ok(duelistHit.notableNames.includes("Guts and Glory"));
    assert.equal(duelistHit.notableNames.includes("Remorseless"), false);

    const mercWheels = rankWheels({
      graph: mercGraph,
      allocatedIds: [50986, 59915],
      metricName: "CombinedDPS",
      nodeMetricGain: new Map([[44605, 250]]),
      maxPointsNeeded: 8,
      limit: 10,
    });
    const mercHit = mercWheels.find((w) => w.notableIds.includes(44605));
    assert.ok(mercHit !== undefined, "expected wheel containing #44605 for Mercenary");
    assert.ok(mercHit.notableNames.includes("Remorseless"));
    assert.equal(mercHit.notableNames.includes("Guts and Glory"), false);

    // Prune a minimal Duelist starting twig ending at #44605 via real shortest path.
    const allocatedPath = [50986, 59915, ...duelistHit.pathNodeIds];
    const duelistPrune = pruneNodes({
      graph: duelistGraph,
      allocatedIds: allocatedPath,
      characterLevel: 90,
      metricName: "CombinedDPS",
      nodeMetricLoss: new Map([[44605, 10]]),
      limit: 10,
    });
    const duelistPruneRow = duelistPrune.find((p) => p.nodeId === 44605);
    assert.equal(duelistPruneRow?.name, "Guts and Glory");

    const mercPrune = pruneNodes({
      graph: mercGraph,
      allocatedIds: allocatedPath,
      characterLevel: 90,
      metricName: "CombinedDPS",
      nodeMetricLoss: new Map([[44605, 10]]),
      limit: 10,
    });
    const mercPruneRow = mercPrune.find((p) => p.nodeId === 44605);
    assert.equal(mercPruneRow?.name, "Remorseless");
  });

  it("handles prototype-chain keys safely and resolves tree highlights without overrides", () => {
    for (const evil of ["__proto__", "constructor", "toString"]) {
      const g = resolveOfflineGraphForClass(routingTree, {
        className: evil,
        ascendClassName: evil,
      });
      assert.equal(g.nodes.get(59915)?.name, "Projectile Damage");
      assert.equal(g.nodes.get(44605)?.name, "Remorseless");
    }

    const loaded = loadBundledOrEngineTreeLua({ preferBundled: true });
    assert.ok(loaded !== null);
    const topoDuelist = parseTreeTopologyFromLua(loaded.text, loaded.treeVersion, {
      className: "Duelist",
    });
    assert.equal(topoDuelist.nodes.get(41210)?.name, "Armed to the Teeth");
    const { graph: directGraph } = topologyToTreeGraph(routingTree.topology, [], {
      className: "Duelist",
    });
    assert.equal(directGraph.nodes.get(41210)?.name, "Armed to the Teeth");

    const abyssalHighlights = resolveAllocatedTreeHighlights({
      allocatedNodes: [2516, 2877],
      overrides: {},
      className: "Witch",
      ascendClassName: "Abyssal Lich",
      treeLuaText: loaded.text,
      lang: "en",
    });
    assert.deepEqual(
      abyssalHighlights.ascendancyNotables.map((n) => n.name),
      ["Steward of Kulemak", "Unwilling Offering"],
    );
  });

  it("preserves classStartFor and switchable flags from live get_tree_topology payloads", async () => {
    const base = createStatefulMockBridge();
    const transport: BridgeTransport = {
      start: base.transport.start,
      health: base.transport.health,
      close: base.transport.close,
      async request(req) {
        if (req.method === "get_tree_topology") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 0,
            result: {
              game: "poe2",
              treeVersion: "1_0",
              nodeCount: 2,
              nodes: [
                {
                  id: 50986,
                  name: "DUELIST",
                  type: "ClassStart",
                  x: 0,
                  y: 0,
                  isJewelSocket: false,
                  isKeystone: false,
                  isNotable: false,
                  isClassStart: true,
                  classStartFor: ["Duelist", "Mercenary"],
                  isAscendancyStart: false,
                  isAscendancy: false,
                  switchable: false,
                  group: 1,
                  stats: [],
                  neighbors: [59915],
                },
                {
                  id: 59915,
                  name: "Attack Damage",
                  type: "Normal",
                  x: 10,
                  y: 0,
                  isJewelSocket: false,
                  isKeystone: false,
                  isNotable: false,
                  isClassStart: false,
                  isAscendancyStart: false,
                  isAscendancy: false,
                  switchable: true,
                  group: 1,
                  stats: ["10% increased Attack Damage"],
                  neighbors: [50986],
                },
              ],
            },
          });
        }
        return base.transport.request(req);
      },
    };
    const worker = createTransportWorkerAdapter(transport, { caps: { treeTopology: true } });
    const topo = await discoverRuntimeTreeTopology(worker, { treeVersion: "1_0" });
    assert.deepEqual(topo.nodes.get(50986)?.classStartFor, ["Duelist", "Mercenary"]);
    assert.equal(topo.nodes.get(50986)?.isSwitchable, undefined);
    assert.equal(topo.nodes.get(59915)?.name, "Attack Damage");
    assert.equal(topo.nodes.get(59915)?.isSwitchable, true);
  });
});
