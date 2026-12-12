// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTreeGraph,
  computeTreeHealthHints,
  enumeratePrunableBranches,
  type TreeNode,
} from "@pob4agents/solvers";

function makeNode(
  id: number,
  name: string,
  neighbors: readonly number[],
  extra: Partial<TreeNode> = {},
): TreeNode {
  return {
    id,
    name,
    kind: "small",
    isClassStart: false,
    isAscendancyStart: false,
    isAscendancy: false,
    isJewelSocket: false,
    groupId: 1,
    stats: [],
    neighbors,
    ...extra,
  };
}

describe("Split Personality tree health hints and branch pruning", () => {
  const graph = buildTreeGraph([
    makeNode(50986, "Mercenary Start", [50990], { kind: "start", isClassStart: true }),
    makeNode(50990, "Unallocated Mercenary Neighbor", [50986]),
    makeNode(44683, "Shadow Start", [10364], { kind: "start", isClassStart: true }),
    makeNode(10364, "Attack Damage", [44683, 55342]),
    makeNode(55342, "Attribute 1", [10364, 17248, 90001]),
    makeNode(17248, "Attribute 2", [55342, 53960]),
    makeNode(53960, "Attribute 3", [17248, 8975]),
    makeNode(8975, "Attribute 4", [53960, 32671]),
    makeNode(32671, "Jewel Socket", [8975], { kind: "jewel", isJewelSocket: true }),
    makeNode(90001, "Stray Dead Twig", [55342]),
  ]);

  it("does not flag nodes adjacent to an active alternate class start as dead-end twigs", () => {
    const allocatedNodes = [50986, 10364, 55342, 17248, 53960, 8975, 32671];
    const hints = computeTreeHealthHints({
      allocatedNodes,
      graph,
      alternateStartNodeIds: new Set([44683]),
    });
    assert.deepEqual(hints.deadTwigIds, []);
    assert.equal(hints.longLeafBranchCount, 0);
  });

  it("still flags a genuine dead-end twig branching off the alternate-start trunk", () => {
    const allocatedNodes = [50986, 10364, 55342, 17248, 53960, 8975, 32671, 90001];
    const hints = computeTreeHealthHints({
      allocatedNodes,
      graph,
      alternateStartNodeIds: new Set([44683]),
    });
    assert.deepEqual(hints.deadTwigIds, [90001]);
    assert.equal(hints.longLeafBranchCount, 0);
  });

  it("treats the virtual alternate class start as a root when enumerating prunable branches", () => {
    const allocatedIds = [50986, 10364, 55342, 17248, 53960, 8975, 32671, 90001];
    const branches = enumeratePrunableBranches({
      graph,
      allocatedIds,
      characterLevel: 90,
      occupiedSocketIds: new Set([32671]),
      alternateStartNodeIds: new Set([44683]),
    });
    assert.ok(branches.some((b) => b.nodeIds.length === 1 && b.nodeIds[0] === 90001));
    assert.equal(
      branches.some((b) => b.nodeIds.includes(44683) || b.nodeIds.includes(10364)),
      false,
    );
  });
});
