// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  discoverRuntimeTreeTopology,
  JEWEL_RADIUS_SIZES,
  type RuntimeTreeTopology,
  resolveJewelRadius,
  scanSpecialJewelRadar,
} from "@pob4agents/analyzer";
import type { JewelRadiusTier } from "@pob4agents/schema";
import { createStatefulMockBridge } from "./mock_bridge.js";

type TopologyNode = RuntimeTreeTopology["jewelSockets"][number];

function makeNode(overrides: Partial<TopologyNode> & { readonly nodeId: number }): TopologyNode {
  return {
    name: `Node ${overrides.nodeId}`,
    x: 0,
    y: 0,
    isJewelSocket: false,
    isKeystone: false,
    isNotable: false,
    isSmall: true,
    isClassStart: false,
    isAscendancyStart: false,
    isAscendancy: false,
    groupId: 1,
    stats: [],
    neighbors: [],
    ...overrides,
  };
}

function makeCustomRadii(scale: number): readonly JewelRadiusTier[] {
  const base: readonly [number, string, number, number][] = [
    [1, "Small", 0, 1000],
    [2, "Medium", 0, 1150],
    [3, "Large", 0, 1300],
    [4, "Very Large", 0, 1500],
    [5, "Variable", 650, 950],
    [6, "Variable", 800, 1100],
    [7, "Variable", 950, 1250],
    [8, "Variable", 1100, 1400],
    [9, "Variable", 1250, 1550],
    [10, "Variable", 1400, 1700],
    [11, "Variable", 1650, 1950],
    [12, "Variable", 1800, 2100],
  ];
  return base.map(([index, label, inner, outer]) => ({
    index,
    label,
    inner,
    outer,
    effectiveInner: Math.round(inner * scale),
    effectiveOuter: Math.round(outer * scale),
  }));
}

describe("dynamic runtime jewel radii passthrough and radar linkage", () => {
  it("parses runtime jewelRadii and maxJewelRadius from get_tree_topology and falls back offline", async () => {
    const customRadii = makeCustomRadii(0.8);
    const worker = {
      slotName: "main",
      lastGoodCode: null,
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 1,
      getCaps: () => ({ treeTopology: true }),
      async call(method: string): Promise<Record<string, unknown>> {
        if (method === "get_tree_topology") {
          return {
            game: "poe2",
            treeVersion: "1_0",
            nodeCount: 2,
            nodes: [
              {
                id: 100,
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
                group: 1,
                stats: [],
                neighbors: [200],
              },
              {
                id: 200,
                name: "Jewel Socket",
                type: "Socket",
                x: 500,
                y: 0,
                isJewelSocket: true,
                isKeystone: false,
                isNotable: false,
                isClassStart: false,
                isAscendancyStart: false,
                isAscendancy: false,
                group: 2,
                stats: [],
                neighbors: [100],
              },
            ],
            jewelRadii: customRadii,
            maxJewelRadius: 1680,
          };
        }
        return {};
      },
      async getEngineDiagnostics() {
        return {};
      },
      async refreshRecovery() {},
    };

    const runtimeTopo = await discoverRuntimeTreeTopology(worker);
    assert.equal(runtimeTopo.source, "bridge_runtime");
    assert.equal(runtimeTopo.jewelRadii?.length, 12);
    assert.equal(runtimeTopo.maxJewelRadius, 1680);

    // Runtime radii take precedence over static JEWEL_RADIUS_SIZES.
    assert.deepEqual(resolveJewelRadius(runtimeTopo, "small"), { outer: 800, inner: 0 });
    assert.deepEqual(resolveJewelRadius(runtimeTopo, "large"), { outer: 1040, inner: 0 });
    assert.deepEqual(resolveJewelRadius(runtimeTopo, "ring_large"), { outer: 1360, inner: 1120 });
    assert.deepEqual(resolveJewelRadius(runtimeTopo, "massive"), { outer: 1680, inner: 0 });

    // Offline topology without runtime jewelRadii falls back to JEWEL_RADIUS_SIZES.
    const offlineTopo: RuntimeTreeTopology = {
      source: "tree_lua",
      treeVersion: "0_5",
      nodes: new Map(),
      jewelSockets: [],
      keystones: [],
      classStartNodeIds: [],
    };
    assert.deepEqual(resolveJewelRadius(offlineTopo, "small"), JEWEL_RADIUS_SIZES.small);
    assert.deepEqual(resolveJewelRadius(offlineTopo, "large"), JEWEL_RADIUS_SIZES.large);
    assert.deepEqual(resolveJewelRadius(offlineTopo, "ring_large"), JEWEL_RADIUS_SIZES.ring_large);
  });

  it("shifts radar coverage across Time-Lost, Controlled Metamorphosis, and From Nothing when runtime jewelRadii change", async () => {
    const start = makeNode({
      nodeId: 100,
      name: "Start",
      isClassStart: true,
      isSmall: false,
      x: -200,
      y: 0,
      neighbors: [101],
    });
    const socket = makeNode({
      nodeId: 101,
      name: "Jewel Socket",
      isJewelSocket: true,
      isSmall: false,
      x: 0,
      y: 0,
      neighbors: [100, 102],
    });
    // Distance 1150 from socket: inside default large (1560), outside scaled 0.8x large (1040).
    const timeLostNotable = makeNode({
      nodeId: 102,
      name: "Edge Notable",
      isNotable: true,
      isSmall: false,
      x: 1150,
      y: 0,
      neighbors: [101],
    });
    // Distance 1250 from socket: inside scaled 0.8x ring_large (1120..1360), outside default ring_large (1680..2040).
    const compactRingNotable = makeNode({
      nodeId: 103,
      name: "Compact Ring Notable",
      isNotable: true,
      isSmall: false,
      x: 0,
      y: 1250,
    });
    const keystone = makeNode({
      nodeId: 200,
      name: "Test Keystone",
      isKeystone: true,
      isSmall: false,
      x: 5000,
      y: 0,
    });
    // Distance 950 from keystone: inside default small (1200), outside scaled 0.8x small (800).
    const keystoneNotable = makeNode({
      nodeId: 201,
      name: "Keystone Halo Notable",
      isNotable: true,
      isSmall: false,
      x: 5950,
      y: 0,
    });

    const baseTopology: RuntimeTreeTopology = {
      source: "injected",
      treeVersion: "1_0",
      nodes: new Map([
        [start.nodeId, start],
        [socket.nodeId, socket],
        [timeLostNotable.nodeId, timeLostNotable],
        [compactRingNotable.nodeId, compactRingNotable],
        [keystone.nodeId, keystone],
        [keystoneNotable.nodeId, keystoneNotable],
      ]),
      jewelSockets: [socket],
      keystones: [keystone],
      classStartNodeIds: [start.nodeId],
    };

    const { transport } = createStatefulMockBridge({
      treeVersion: "1_0",
      allocatedNodes: [100, 101, 102],
    });

    const defaultReport = await scanSpecialJewelRadar(transport, {
      topologyOverride: { ...baseTopology, jewelRadii: makeCustomRadii(1.2), maxJewelRadius: 2520 },
      families: ["Time-Lost", "Controlled Metamorphosis", "From Nothing"],
      radiusTier: "large",
    });
    const defaultTimeLost = defaultReport.candidates.find((c) => c.jewelFamily === "Time-Lost");
    const defaultCm = defaultReport.candidates.find(
      (c) => c.jewelFamily === "Controlled Metamorphosis",
    );
    const defaultFn = defaultReport.candidates.find((c) => c.jewelFamily === "From Nothing");
    assert.ok(defaultTimeLost !== undefined);
    assert.equal(defaultTimeLost.allocatedInRadiusCount, 1); // Edge Notable (1150) inside 1560; class start excluded
    assert.equal(defaultCm, undefined); // 1250 is below default ring_large inner (1680)
    assert.ok(defaultFn !== undefined); // 950 is inside default small (1200)

    const scaledReport = await scanSpecialJewelRadar(transport, {
      topologyOverride: { ...baseTopology, jewelRadii: makeCustomRadii(0.8), maxJewelRadius: 1680 },
      families: ["Time-Lost", "Controlled Metamorphosis", "From Nothing"],
      radiusTier: "large",
    });
    const scaledTimeLost = scaledReport.candidates.find((c) => c.jewelFamily === "Time-Lost");
    const scaledCm = scaledReport.candidates.find(
      (c) => c.jewelFamily === "Controlled Metamorphosis",
    );
    const scaledFn = scaledReport.candidates.find((c) => c.jewelFamily === "From Nothing");
    assert.equal(scaledTimeLost, undefined); // Edge Notable (1150) now outside 1040 so socket covers 0 eligible nodes
    assert.ok(scaledCm !== undefined); // 1250 now falls inside scaled ring_large (1120..1360)
    assert.deepEqual(scaledCm.unallocatedNotablesInRadius, ["Compact Ring Notable"]);
    assert.equal(scaledFn, undefined); // 950 now outside scaled small (800)
  });
});
