// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ENTWINED_REALITIES_NODE_ID } from "@pob4agents/game-data";
import {
  buildTreeGraph,
  solveTreeRoute,
  type TreeNode,
  validateTreeRoute,
} from "@pob4agents/solvers";

function makeNode(
  overrides: Partial<TreeNode> & { readonly id: number; readonly name: string },
): TreeNode {
  return {
    kind: "small",
    isAscendancy: false,
    isClassStart: false,
    isAscendancyStart: false,
    isJewelSocket: false,
    groupId: 1,
    stats: [],
    neighbors: [],
    ...overrides,
  };
}

describe("solveTreeRoute Entwined Realities Keystone support invariants", () => {
  it("retains implicit supporting Keystone K when targets A and B are both inside K's jump radius", () => {
    // Minimal counterexample: S -- K -- A, plus isolated B inside K's jump radius.
    // K is NOT an explicit target; sharedTargets = [A, B, #32905].
    const S = 1;
    const K = 2;
    const A = 3;
    const B = 4;
    const B_ISLAND = 5;
    const ASC_START = 900;
    const ER = ENTWINED_REALITIES_NODE_ID;

    const graph = buildTreeGraph(
      [
        makeNode({
          id: S,
          name: "Druid Start",
          kind: "start",
          isClassStart: true,
          x: 0,
          y: 0,
          neighbors: [K],
        }),
        makeNode({
          id: K,
          name: "Mind Over Matter",
          kind: "keystone",
          x: 100,
          y: 0,
          neighbors: [S, A],
        }),
        makeNode({ id: A, name: "Target A", kind: "notable", x: 200, y: 0, neighbors: [K] }),
        makeNode({
          id: B,
          name: "Disconnected Cluster B",
          kind: "notable",
          x: 900,
          y: 0,
          neighbors: [B_ISLAND],
        }),
        makeNode({
          id: B_ISLAND,
          name: "Cluster B Neighbor",
          kind: "small",
          x: 1600,
          y: 0,
          neighbors: [B],
        }),
        makeNode({
          id: ASC_START,
          name: "Oracle Start",
          kind: "ascendancyStart",
          isAscendancy: true,
          isAscendancyStart: true,
          ascendancyName: "Oracle",
          neighbors: [ER],
        }),
        makeNode({
          id: ER,
          name: "Entwined Realities",
          kind: "ascendancy",
          isAscendancy: true,
          ascendancyName: "Oracle",
          neighbors: [ASC_START],
        }),
      ],
      [],
      1260,
    );

    const res = solveTreeRoute({
      graph,
      rootIds: [S],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ASC_START],
      sharedTargets: [A, B, ER],
      wsCap: 24,
    });

    assert.equal(res.ok, true, "route must succeed with K pinned to support jumped targets");
    assert.equal(res.validation.valid, true);
    assert.equal(res.shared.includes(K), true, "supporting Keystone K must be retained");
    assert.equal(res.shared.includes(A), true);
    assert.equal(res.shared.includes(B), true);
    assert.equal(res.shared.includes(ER), true);
    assert.deepEqual(res.unreachable.shared, []);

    // Confirm forged route without K fails validation
    const forged = validateTreeRoute({
      graph,
      rootIds: [S],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ASC_START],
      shared: [S, A, B, ASC_START, ER],
      wsCap: 24,
    });
    assert.equal(forged.valid, false);
    assert.deepEqual(forged.disconnectedShared, [A, B]);
  });

  it("converges cleanly without oscillating when an alternate path exists around an intermediate Keystone", () => {
    // S -- K -- X -- A and S -- Y -- A (shorter alternate), plus isolated B inside K's radius,
    // and C physically behind K (K -- C) while A and B are both inside K's jump radius.
    const S = 10;
    const K = 11;
    const X = 12;
    const Y = 13;
    const A = 14;
    const B = 15;
    const B_ISLAND = 16;
    const ASC_START = 910;
    const ER = ENTWINED_REALITIES_NODE_ID;

    const graph = buildTreeGraph(
      [
        makeNode({
          id: S,
          name: "Druid Start",
          kind: "start",
          isClassStart: true,
          x: 0,
          y: 0,
          neighbors: [K, Y],
        }),
        makeNode({ id: K, name: "Keystone K", kind: "keystone", x: 500, y: 0, neighbors: [S, X] }),
        makeNode({ id: X, name: "Bridge X", x: 800, y: 0, neighbors: [K, A] }),
        makeNode({ id: Y, name: "Alt Y", x: 100, y: 2000, neighbors: [S, A] }),
        makeNode({ id: A, name: "Target A", kind: "notable", x: 900, y: 0, neighbors: [X, Y] }),
        makeNode({
          id: B,
          name: "Disconnected Cluster B",
          kind: "notable",
          x: 1500,
          y: 0,
          neighbors: [B_ISLAND],
        }),
        makeNode({
          id: B_ISLAND,
          name: "Cluster B Neighbor",
          kind: "small",
          x: 2200,
          y: 0,
          neighbors: [B],
        }),
        makeNode({
          id: ASC_START,
          name: "Oracle Start",
          kind: "ascendancyStart",
          isAscendancy: true,
          isAscendancyStart: true,
          ascendancyName: "Oracle",
          neighbors: [ER],
        }),
        makeNode({
          id: ER,
          name: "Entwined Realities",
          kind: "ascendancy",
          isAscendancy: true,
          ascendancyName: "Oracle",
          neighbors: [ASC_START],
        }),
      ],
      [],
      1260,
    );

    // Force K on pass 0 by forbidding Y, then test without forbidding Y while targeting K-adjacent chain
    const resForbidY = solveTreeRoute({
      graph,
      rootIds: [S],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ASC_START],
      sharedTargets: [A, B, ER],
      forbidNodeIds: [Y],
      wsCap: 24,
    });
    assert.equal(resForbidY.ok, true);
    assert.equal(resForbidY.validation.valid, true);
    assert.equal(resForbidY.shared.includes(K), true);
    assert.equal(resForbidY.shared.includes(A), true);
    assert.equal(resForbidY.shared.includes(B), true);
  });

  it("never returns an unsupported jumped node when an explicit Keystone target is physically unreachable", () => {
    const S = 20;
    const K_UNREACH = 21;
    const TARGET_IN_RADIUS = 22;
    const ASC_START = 920;
    const ER = ENTWINED_REALITIES_NODE_ID;

    const graph = buildTreeGraph(
      [
        makeNode({
          id: S,
          name: "Druid Start",
          kind: "start",
          isClassStart: true,
          x: 0,
          y: 0,
          neighbors: [],
        }),
        makeNode({
          id: K_UNREACH,
          name: "Disconnected Keystone",
          kind: "keystone",
          x: 5000,
          y: 0,
          neighbors: [TARGET_IN_RADIUS],
        }),
        makeNode({
          id: TARGET_IN_RADIUS,
          name: "Target Near Unreachable Keystone",
          kind: "notable",
          x: 5500,
          y: 0,
          neighbors: [K_UNREACH],
        }),
        makeNode({
          id: ASC_START,
          name: "Oracle Start",
          kind: "ascendancyStart",
          isAscendancy: true,
          isAscendancyStart: true,
          ascendancyName: "Oracle",
          neighbors: [ER],
        }),
        makeNode({
          id: ER,
          name: "Entwined Realities",
          kind: "ascendancy",
          isAscendancy: true,
          ascendancyName: "Oracle",
          neighbors: [ASC_START],
        }),
      ],
      [],
      1260,
    );

    const res = solveTreeRoute({
      graph,
      rootIds: [S],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ASC_START],
      sharedTargets: [K_UNREACH, TARGET_IN_RADIUS, ER],
      wsCap: 24,
    });

    assert.equal(res.ok, false);
    assert.equal(
      res.shared.includes(TARGET_IN_RADIUS),
      false,
      "node near unreachable Keystone must NOT be falsely jump-added",
    );
    assert.equal(res.unreachable.shared.includes(K_UNREACH), true);
    assert.equal(res.unreachable.shared.includes(TARGET_IN_RADIUS), true);
  });

  it("re-evaluates previously unlock-gated Keystones once required ascendancy nodes become allocated", () => {
    // Keystone K is locked until Oracle ascendancy node UNLOCK_NODE is allocated.
    // On pass 0, knownAllocated only has starts so K is locked/unreachable; after ascRes allocates
    // UNLOCK_NODE, physicallyConnected grows, clearing unreachableKeystones so pass 1 reaches K and jumps B.
    const S = 30;
    const K = 31;
    const B = 32;
    const B_ISLAND = 33;
    const ASC_START = 930;
    const UNLOCK_NODE = 931;
    const ER = ENTWINED_REALITIES_NODE_ID;

    const graph = buildTreeGraph(
      [
        makeNode({
          id: S,
          name: "Druid Start",
          kind: "start",
          isClassStart: true,
          x: 0,
          y: 0,
          neighbors: [K],
        }),
        makeNode({
          id: K,
          name: "Unlock-Gated Keystone",
          kind: "keystone",
          x: 200,
          y: 0,
          neighbors: [S],
          unlockConstraint: {
            nodes: [UNLOCK_NODE],
          },
        }),
        makeNode({
          id: B,
          name: "Jump Target Near Gated Keystone",
          kind: "notable",
          x: 1100,
          y: 0,
          neighbors: [B_ISLAND],
        }),
        makeNode({
          id: B_ISLAND,
          name: "Cluster Neighbor",
          kind: "small",
          x: 1900,
          y: 0,
          neighbors: [B],
        }),
        makeNode({
          id: ASC_START,
          name: "Oracle Start",
          kind: "ascendancyStart",
          isAscendancy: true,
          isAscendancyStart: true,
          ascendancyName: "Oracle",
          neighbors: [UNLOCK_NODE],
        }),
        makeNode({
          id: UNLOCK_NODE,
          name: "Unseen Path",
          kind: "ascendancy",
          isAscendancy: true,
          ascendancyName: "Oracle",
          neighbors: [ASC_START, ER],
        }),
        makeNode({
          id: ER,
          name: "Entwined Realities",
          kind: "ascendancy",
          isAscendancy: true,
          ascendancyName: "Oracle",
          neighbors: [UNLOCK_NODE],
        }),
      ],
      [],
      1260,
    );

    const res = solveTreeRoute({
      graph,
      rootIds: [S],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ASC_START],
      sharedTargets: [K, B, ER],
      wsCap: 24,
    });

    assert.equal(res.ok, true, "unlock-gated Keystone must be re-evaluated once prereq allocates");
    assert.equal(res.validation.valid, true);
    assert.equal(res.shared.includes(UNLOCK_NODE), true);
    assert.equal(res.shared.includes(K), true);
    assert.equal(res.shared.includes(B), true);
    assert.deepEqual(res.unreachable.shared, []);
  });
});
