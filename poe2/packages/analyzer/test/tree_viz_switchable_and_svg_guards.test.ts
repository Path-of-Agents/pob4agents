// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTreeScene,
  describeNodeAnchor,
  loadTreeVizBaseMap,
  renderTreeSceneSvg,
  type TreeScene,
  type TreeVizBaseMap,
  type TreeVizNode,
} from "@pob4agents/analyzer";

describe("tree_viz analyzer guards: isSwitchable class switching & renderTreeSceneSvg finite-coord guard", () => {
  it("resolves all 175 PoE2 1.0 isSwitchable nodes when className/ascendClassName are passed into loadTreeVizBaseMap", () => {
    const duelistMap = loadTreeVizBaseMap({
      className: "Duelist",
      ascendClassName: "Master at Arms",
    });
    const mercMap = loadTreeVizBaseMap({
      className: "Mercenary",
      ascendClassName: "Witchhunter",
    });

    let switchableCount = 0;
    let diffCount = 0;
    for (const [id, dNode] of duelistMap.nodes.entries()) {
      if (dNode.isSwitchable === true) {
        switchableCount += 1;
        const mNode = mercMap.nodes.get(id);
        if (mNode !== undefined && mNode.name !== dNode.name) {
          diffCount += 1;
        }
      }
    }
    assert.equal(switchableCount, 175, `expected 175 isSwitchable nodes, got ${switchableCount}`);
    assert.ok(
      diffCount >= 16,
      `expected >= 16 Duelist vs Mercenary node differences, got ${diffCount}`,
    );

    // Shared Duelist/Mercenary starting notable switches name and stats accurately.
    const duelist41210 = duelistMap.nodes.get(41210);
    const merc41210 = mercMap.nodes.get(41210);
    assert.ok(duelist41210 !== undefined && merc41210 !== undefined);
    assert.notEqual(duelist41210.name, merc41210.name);

    const duelist59915 = duelistMap.nodes.get(59915);
    const merc59915 = mercMap.nodes.get(59915);
    assert.ok(duelist59915 !== undefined && merc59915 !== undefined);
    assert.notEqual(duelist59915.name, merc59915.name);

    // Layer 0 anchor inherits class-switched display name when no CN override collides.
    const dAnchor = describeNodeAnchor(duelistMap, 41210);
    const mAnchor = describeNodeAnchor(mercMap, 41210);
    assert.ok(dAnchor !== undefined && mAnchor !== undefined);
    assert.ok(dAnchor.clockLabel.endsWith("点钟"));
    assert.ok(dAnchor.summary.includes("#41210"));
  });

  it("guards renderTreeSceneSvg against NaN/Infinity node coords, jewel radii, mainBounds, and render options", () => {
    const cleanMap = loadTreeVizBaseMap({ className: "Duelist" });
    const badNode: TreeVizNode = {
      nodeId: 999901,
      name: "PoisonedCoord",
      stats: [],
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
      kind: "notable",
      groupId: 1,
      isAscendancy: false,
      neighbors: [50986],
    };
    const goodNode: TreeVizNode = {
      nodeId: 999902,
      name: "CleanCoord",
      stats: [],
      x: 1200,
      y: -1400,
      kind: "notable",
      groupId: 1,
      isAscendancy: false,
      neighbors: [999901],
    };

    const nodes = new Map<number, TreeVizNode>(cleanMap.nodes);
    nodes.set(badNode.nodeId, badNode);
    nodes.set(goodNode.nodeId, goodNode);

    const poisonedMap: TreeVizBaseMap = {
      ...cleanMap,
      nodes,
      mainNodeIds: [...cleanMap.mainNodeIds, badNode.nodeId, goodNode.nodeId],
      mainEdges: [
        ...cleanMap.mainEdges,
        {
          from: badNode.nodeId,
          to: goodNode.nodeId,
          orbit: 1,
          arc: {
            cx: Number.NaN,
            cy: Number.NaN,
            radius: Number.POSITIVE_INFINITY,
            startAngle: 0,
            endAngle: 1,
            startX: Number.NaN,
            startY: Number.NaN,
            endX: goodNode.x,
            endY: goodNode.y,
          },
        },
      ],
      mainBounds: {
        minX: Number.NaN,
        maxX: Number.POSITIVE_INFINITY,
        minY: Number.NEGATIVE_INFINITY,
        maxY: Number.NaN,
      },
    };

    const baseScene = buildTreeScene(poisonedMap, {
      title: "Finite Coord Guard Test",
      allocated: [badNode.nodeId, goodNode.nodeId],
      paths: [{ id: "p1", label: "Path", nodeIds: [badNode.nodeId, goodNode.nodeId] }],
      focusNodeIds: [badNode.nodeId],
    });
    const poisonedScene: TreeScene = {
      ...baseScene,
      jewels: [
        {
          kind: "controlled_metamorphosis",
          socketNodeId: badNode.nodeId,
          centerX: Number.NaN,
          centerY: Number.POSITIVE_INFINITY,
          tier: "ring_large",
          innerRadius: Number.NaN,
          outerRadius: Number.POSITIVE_INFINITY,
          hitNodeIds: [],
          hitNotableIds: [],
          shortestPathNodeIds: [],
          label: "Bad CM",
          color: "#f59e0b",
        },
        {
          kind: "time_lost",
          socketNodeId: goodNode.nodeId,
          centerX: goodNode.x,
          centerY: goodNode.y,
          tier: "large",
          radius: Number.NaN,
          hitNodeIds: [],
          label: "Bad TL",
          color: "#38bdf8",
        },
      ],
    };

    const rendered = renderTreeSceneSvg(poisonedMap, poisonedScene, {
      width: Number.NaN,
      height: Number.POSITIVE_INFINITY,
      padding: Number.NaN,
    });
    assert.ok(rendered.svg.startsWith("<svg "));
    assert.ok(rendered.svg.endsWith("</svg>"));
    assert.equal(rendered.svg.includes("NaN"), false, "SVG must not contain NaN");
    assert.equal(rendered.svg.includes("Infinity"), false, "SVG must not contain Infinity");
    assert.ok(Number.isFinite(rendered.focusBounds.minX));
    assert.ok(Number.isFinite(rendered.focusBounds.maxX));
    assert.ok(Number.isFinite(rendered.focusBounds.minY));
    assert.ok(Number.isFinite(rendered.focusBounds.maxY));
  });
});
