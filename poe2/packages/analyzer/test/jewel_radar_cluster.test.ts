// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type RuntimeTreeTopology, scanSpecialJewelRadar } from "@pob4agents/analyzer";
import type { JewelRadiusTier } from "@pob4agents/schema";
import { createStatefulMockBridge } from "./mock_bridge.js";

type TopologyNode = RuntimeTreeTopology["jewelSockets"][number];

interface MutableNode {
  readonly nodeId: number;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly isJewelSocket: boolean;
  readonly isKeystone: boolean;
  readonly isNotable: boolean;
  readonly isSmall: boolean;
  readonly isClassStart: boolean;
  readonly isAscendancyStart: boolean;
  readonly isAscendancy: boolean;
  readonly groupId: number;
  readonly stats: readonly string[];
  readonly neighbors: number[];
}

function makeRadii(scale: number): readonly JewelRadiusTier[] {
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

interface GraphBuilder {
  readonly addNode: (
    nodeId: number,
    opts: {
      readonly name: string;
      readonly x: number;
      readonly y: number;
      readonly kind: "classStart" | "socket" | "notable" | "small" | "keystone";
      readonly alloc?: boolean | undefined;
    },
  ) => MutableNode;
  readonly link: (a: number, b: number) => void;
}

function populatePairAndClusterSockets(g: GraphBuilder): void {
  // 6 distinct 2-circle overlap clusters (sockets 1005..1016) so total hotspots >= 7 (> Top 5).
  for (let c = 0; c < 6; c += 1) {
    const sA = 1005 + c * 2;
    const sB = sA + 1;
    const cx = -30000 + c * 8000;
    const cy = 10000;
    g.addNode(sA, { name: `Pair Socket ${sA}`, x: cx, y: cy, kind: "socket", alloc: false });
    g.addNode(sB, { name: `Pair Socket ${sB}`, x: cx + 800, y: cy, kind: "socket", alloc: false });
    g.link(6, sA);
    g.link(sA, sB);
    const notableCnt = Math.max(1, 3 - Math.floor(c / 2));
    for (let k = 0; k < notableCnt; k += 1) {
      g.addNode(5000 + c * 20 + k, {
        name: `Pair ${c + 1} Notable ${k + 1}`,
        x: cx + 400,
        y: cy + (k + 1) * 60,
        kind: "notable",
        alloc: true,
      });
    }
    for (let k = 0; k < 2; k += 1) {
      g.addNode(5010 + c * 20 + k, {
        name: `Pair ${c + 1} Small ${k + 1}`,
        x: cx + 400,
        y: cy - (k + 1) * 60,
        kind: "small",
        alloc: true,
      });
    }
  }

  // Remaining 44 isolated sockets (1017..1060) to reach 60 total sockets.
  for (let s = 1017; s <= 1060; s += 1) {
    const idx = s - 1017;
    const sx = -80000 + idx * 5000;
    const sy = -25000;
    g.addNode(s, { name: `Cluster Socket ${s}`, x: sx, y: sy, kind: "socket", alloc: false });
    g.link(6, s);
    g.addNode(6000 + idx, {
      name: `Cluster Small ${idx}`,
      x: sx + 200,
      y: sy,
      kind: "small",
      alloc: true,
    });
  }

  // Keystone + nearby unallocated notables for From Nothing & Megalomaniac coverage.
  g.addNode(9000, { name: "Cluster Keystone", x: 0, y: 40000, kind: "keystone", alloc: false });
  g.addNode(9001, { name: "Keystone Notable A", x: 400, y: 40000, kind: "notable", alloc: false });
  g.addNode(9002, { name: "Keystone Notable B", x: -400, y: 40000, kind: "notable", alloc: false });
}

function buildSixtySocketClusterTopology(radiiScale = 1.2): {
  readonly topology: RuntimeTreeTopology;
  readonly allocatedNodes: number[];
} {
  const nodes = new Map<number, MutableNode>();
  const allocated = new Set<number>();

  function addNode(
    nodeId: number,
    opts: {
      readonly name: string;
      readonly x: number;
      readonly y: number;
      readonly kind: "classStart" | "socket" | "notable" | "small" | "keystone";
      readonly alloc?: boolean | undefined;
    },
  ): MutableNode {
    const nd: MutableNode = {
      nodeId,
      name: opts.name,
      x: opts.x,
      y: opts.y,
      isJewelSocket: opts.kind === "socket",
      isKeystone: opts.kind === "keystone",
      isNotable: opts.kind === "notable",
      isSmall: opts.kind === "small",
      isClassStart: opts.kind === "classStart",
      isAscendancyStart: false,
      isAscendancy: false,
      groupId: Math.floor(nodeId / 100),
      stats: [],
      neighbors: [],
    };
    nodes.set(nodeId, nd);
    if (opts.alloc) allocated.add(nodeId);
    return nd;
  }

  function link(a: number, b: number): void {
    const na = nodes.get(a);
    const nb = nodes.get(b);
    if (na === undefined || nb === undefined || a === b) return;
    if (!na.neighbors.includes(b)) na.neighbors.push(b);
    if (!nb.neighbors.includes(a)) nb.neighbors.push(a);
  }

  // Class start & allocated core spine.
  addNode(1, { name: "Class Start", x: -4000, y: 0, kind: "classStart", alloc: true });
  let prev = 1;
  for (let id = 2; id <= 6; id += 1) {
    addNode(id, { name: `Spine ${id}`, x: -4000 + id * 300, y: 0, kind: "small", alloc: true });
    link(prev, id);
    prev = id;
  }

  // Triple-overlap hotspot cluster around (0, 0): sockets 1001 (allocated, pathCost=0),
  // 1002 (pathCost=1), and 1003 (pathCost=2). Distance between sockets is 800 (< 1560 Large).
  addNode(1001, { name: "Jewel Socket 1001", x: 0, y: 0, kind: "socket", alloc: true });
  link(6, 1001);

  addNode(1002, { name: "Jewel Socket 1002", x: 800, y: 0, kind: "socket", alloc: false });
  link(1001, 1002);

  addNode(2001, { name: "Bridge To 1003", x: 400, y: 500, kind: "small", alloc: false });
  addNode(1003, { name: "Jewel Socket 1003", x: 400, y: 700, kind: "socket", alloc: false });
  link(1001, 2001);
  link(2001, 1003);

  // Shared nodes inside ALL 3 circles (1001, 1002, 1003) at Large (1560), outside at 0.3x (390).
  addNode(3001, { name: "Triple Core Notable A", x: 400, y: 200, kind: "notable", alloc: true });
  addNode(3002, { name: "Triple Core Notable B", x: 400, y: 300, kind: "notable", alloc: true });
  addNode(3003, { name: "Triple Small A", x: 350, y: 250, kind: "small", alloc: true });
  addNode(3004, { name: "Triple Small B", x: 450, y: 250, kind: "small", alloc: true });
  link(1001, 3001);
  link(3001, 3002);
  link(3001, 3003);
  link(3002, 3004);

  // Extra allocated notable only in 1001 & 1002 (ring_large unallocated notable at dist ~1850 from 1001).
  addNode(3005, { name: "Allocated Near 1001", x: -400, y: 0, kind: "notable", alloc: true });
  link(1001, 3005);
  addNode(3006, { name: "Ring Target Notable A", x: -1850, y: 0, kind: "notable", alloc: false });
  addNode(3007, { name: "Ring Target Notable B", x: 0, y: -1850, kind: "notable", alloc: false });

  // Remote high-density cluster socket 1004: 16 hops away from allocated node 1001,
  // with MORE raw allocated passives (5 notables + 6 smalls) than socket 1001.
  let chainPrev = 1001;
  for (let step = 1; step <= 15; step += 1) {
    const hopId = 4000 + step;
    addNode(hopId, {
      name: `Detour Hop ${step}`,
      x: 20000 + step * 400,
      y: 20000,
      kind: "small",
      alloc: false,
    });
    link(chainPrev, hopId);
    chainPrev = hopId;
  }
  addNode(1004, {
    name: "Remote Dense Socket 1004",
    x: 30000,
    y: 20000,
    kind: "socket",
    alloc: false,
  });
  link(chainPrev, 1004);
  for (let i = 0; i < 5; i += 1) {
    addNode(4100 + i, {
      name: `Remote Notable ${i + 1}`,
      x: 30000 + (i + 1) * 100,
      y: 20000 + 50,
      kind: "notable",
      alloc: true,
    });
  }
  for (let i = 0; i < 6; i += 1) {
    addNode(4200 + i, {
      name: `Remote Small ${i + 1}`,
      x: 30000 - (i + 1) * 100,
      y: 20000 - 50,
      kind: "small",
      alloc: true,
    });
  }

  populatePairAndClusterSockets({ addNode, link });

  const readonlyNodes = new Map<number, TopologyNode>();
  const jewelSockets: TopologyNode[] = [];
  const keystones: TopologyNode[] = [];
  const classStartNodeIds: number[] = [];
  for (const nd of nodes.values()) {
    readonlyNodes.set(nd.nodeId, nd);
    if (nd.isJewelSocket) jewelSockets.push(nd);
    if (nd.isKeystone) keystones.push(nd);
    if (nd.isClassStart) classStartNodeIds.push(nd.nodeId);
  }
  jewelSockets.sort((a, b) => a.nodeId - b.nodeId);
  keystones.sort((a, b) => a.nodeId - b.nodeId);

  const radii = makeRadii(radiiScale);
  const maxJewelRadius = Math.max(...radii.map((r) => r.effectiveOuter));
  return {
    topology: {
      source: "injected",
      treeVersion: "1_0",
      nodes: readonlyNodes,
      jewelSockets,
      keystones,
      classStartNodeIds,
      jewelRadii: radii,
      maxJewelRadius,
    },
    allocatedNodes: [...allocated],
  };
}

describe("60-socket cluster jewel-radar path cost, Stage-2 family quota, and overlap hotspots", () => {
  it("penalizes distant sockets, preserves per-family Stage-2 quotas, ranks Top-5 overlapHotspots, and bounds JSON size", async () => {
    const { topology, allocatedNodes } = buildSixtySocketClusterTopology(1.2);
    assert.equal(topology.jewelSockets.length, 60);

    const { transport } = createStatefulMockBridge({
      treeVersion: "1_0",
      allocatedNodes,
    });

    const report = await scanSpecialJewelRadar(transport, {
      topologyOverride: topology,
      radiusTier: "large",
      topStage2: 12,
    });

    assert.equal(report.discoveredSocketCount, 60);
    assert.ok(
      report.stage1CandidateCount > 120,
      `expected >120 Stage-1 candidates across 60 sockets, got ${report.stage1CandidateCount}`,
    );
    assert.equal(report.stage2EvaluatedCount, 12);
    assert.equal(report.tradeDescriptors.length, report.candidates.length);

    // Every probe-bearing enabled family must receive Stage-2 evaluation slots without starvation.
    const stage2Families = new Set(
      report.candidates.filter((c) => c.evaluatedInStage2).map((c) => c.jewelFamily),
    );
    for (const fam of [
      "Time-Lost",
      "Against the Darkness",
      "Controlled Metamorphosis",
      "From Nothing",
      "Megalomaniac",
    ] as const) {
      assert.ok(stage2Families.has(fam), `Expected family '${fam}' to receive Stage-2 quota`);
    }

    // Check path cost & allocated flags on Time-Lost candidates specifically.
    const tlReport = await scanSpecialJewelRadar(transport, {
      topologyOverride: topology,
      families: ["Time-Lost"],
      radiusTier: "large",
      topStage2: 12,
    });
    const sock1001 = tlReport.candidates.find((c) => c.socketNodeId === 1001);
    const sock1002 = tlReport.candidates.find((c) => c.socketNodeId === 1002);
    const sock1004 = tlReport.candidates.find((c) => c.socketNodeId === 1004);
    assert.ok(sock1001 !== undefined && sock1002 !== undefined && sock1004 !== undefined);
    assert.equal(sock1001.allocated, true);
    assert.equal(sock1001.pathCost, 0);
    assert.equal(sock1002.allocated, false);
    assert.equal(sock1002.pathCost, 1);
    assert.equal(sock1004.allocated, false);
    assert.equal(sock1004.pathCost, 16);
    // Allocated (pathCost=0) and on-path (pathCost=1) sockets outrank remote dense socket (pathCost=16).
    assert.ok(
      sock1001.prefilterScore > sock1004.prefilterScore,
      `expected allocated socket 1001 (${sock1001.prefilterScore}) > remote dense 1004 (${sock1004.prefilterScore})`,
    );
    assert.ok(
      sock1002.prefilterScore > sock1004.prefilterScore,
      `expected on-path socket 1002 (${sock1002.prefilterScore}) > remote dense 1004 (${sock1004.prefilterScore})`,
    );

    // Overlap hotspots: Top-5 cap, 3-circle hotspot ranked #1, followed by 2-circle hotspots.
    assert.equal(report.overlapHotspots.length, 5);
    const topHotspot = report.overlapHotspots[0];
    assert.ok(topHotspot !== undefined);
    assert.equal(topHotspot.overlapCount, 3);
    assert.deepEqual(topHotspot.socketNodeIds, [1001, 1002, 1003]);
    assert.equal(topHotspot.allocatedNotableCount, 3);
    assert.equal(topHotspot.allocatedNodeCount, 5);
    assert.equal(topHotspot.allocatedSocketCount, 1);
    for (let i = 1; i < report.overlapHotspots.length; i += 1) {
      const prevH = report.overlapHotspots[i - 1];
      const curH = report.overlapHotspots[i];
      assert.ok(prevH !== undefined && curH !== undefined);
      assert.ok(curH.overlapCount >= 2);
      assert.ok(
        prevH.overlapCount > curH.overlapCount ||
          (prevH.overlapCount === curH.overlapCount &&
            prevH.allocatedNotableCount >= curH.allocatedNotableCount),
      );
    }

    // Serialized JSON output stays compact even on a 60-socket cluster tree.
    const jsonBytes = Buffer.byteLength(JSON.stringify(report), "utf8");
    assert.ok(
      jsonBytes < 48_000,
      `expected bounded 60-socket radar JSON payload (<48KB), got ${jsonBytes} bytes`,
    );
  });

  it("updates overlapHotspots dynamically when runtime jewelRadii shrink below socket spacing", async () => {
    // At scale 0.3, Large effectiveOuter = 390 (< 400 half-spacing), so 3-circle overlap disappears.
    const { topology, allocatedNodes } = buildSixtySocketClusterTopology(0.3);
    const { transport } = createStatefulMockBridge({
      treeVersion: "1_0",
      allocatedNodes,
    });
    const report = await scanSpecialJewelRadar(transport, {
      topologyOverride: topology,
      families: ["Time-Lost"],
      radiusTier: "large",
    });
    assert.equal(
      report.overlapHotspots.some((h) => h.overlapCount >= 3),
      false,
      "expected 3-circle overlap to disappear when runtime radius shrinks below socket spacing",
    );
  });

  it("handles non-finite topStage2 and maxHotspots boundaries safely", async () => {
    const { topology, allocatedNodes } = buildSixtySocketClusterTopology(1.2);
    const { transport } = createStatefulMockBridge({
      treeVersion: "1_0",
      allocatedNodes,
    });

    const nanReport = await scanSpecialJewelRadar(transport, {
      topologyOverride: topology,
      radiusTier: "large",
      topStage2: Number.NaN,
      maxHotspots: Number.NaN,
    });
    assert.equal(nanReport.stage2EvaluatedCount, 12);
    assert.equal(nanReport.overlapHotspots.length, 5);

    const infHotspots = await scanSpecialJewelRadar(transport, {
      topologyOverride: topology,
      families: ["Time-Lost"],
      radiusTier: "large",
      topStage2: Number.POSITIVE_INFINITY,
      maxHotspots: Number.POSITIVE_INFINITY,
    });
    assert.equal(infHotspots.stage2EvaluatedCount, 12);
    assert.equal(infHotspots.overlapHotspots.length, 5);

    const zeroHotspots = await scanSpecialJewelRadar(transport, {
      topologyOverride: topology,
      families: ["Time-Lost"],
      radiusTier: "large",
      maxHotspots: 0,
    });
    assert.equal(zeroHotspots.overlapHotspots.length, 0);
  });
});
