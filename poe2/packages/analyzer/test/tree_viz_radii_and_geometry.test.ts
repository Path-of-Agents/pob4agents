// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as analyzerExports from "@pob4agents/analyzer";
import {
  CONTROLLED_METAMORPHOSIS_RING_TIERS,
  describeNodeAnchor,
  findNodesInRadius,
  JEWEL_RADIUS_SIZES,
  loadTreeVizBaseMap,
  loadTreeVizCnDictionary,
  parseJewelRadiiFromLua,
  parseTreeTopologyFromLua,
  resolveJewelRadius,
} from "@pob4agents/analyzer";
import { loadBundledOrEngineTreeLua } from "@pob4agents/lua-bridge";
import {
  computeConnectorArc,
  computeGroupOrbitArc,
  ORBIT_STRAIGHT_SENTINEL,
} from "../src/tree_viz/arcs.js";
import { extractTreeVizBaseMapFromLua } from "../src/tree_viz/geometry.js";
import { MAIN_TREE_MAX_RADIUS } from "../src/tree_viz/types.js";

/**
 * Exact PoE2 1.0 Controlled Metamorphosis `ring_large` (`1176..1428`) non-small node hits
 * across the 6 target ceiling sockets (26/26 hits: 24 notables + 1 keystone + 1 jewel socket).
 */
const EXPECTED_1_0_SIX_SOCKET_CM_HITS: Readonly<Record<number, readonly number[]>> = {
  58953: [4985, 6544, 8881, 15484, 16626, 64525],
  38296: [20916, 44573],
  32671: [17254, 27176, 60692],
  60234: [20289, 20511, 27049, 29762, 49214, 54289, 56112],
  15438: [39911, 40990, 41601, 48103, 55982, 64601],
  45196: [17330, 50392],
} as const;

describe("PoE2 1.0 jewel radii calibration, switchable variants, orbit arcs, and Layer 0 anchors", () => {
  it("parses exact 1.0 constants.jewelRadius (*1.2) and reproduces 26/26 Controlled Metamorphosis hits across 6 target sockets", () => {
    const loaded = loadBundledOrEngineTreeLua({ preferBundled: true });
    assert.ok(loaded !== null, "bundled tree_1_0.lua.gz must be locatable");

    const parsedRadii = parseJewelRadiiFromLua(loaded.text);
    assert.ok(parsedRadii !== null);
    assert.equal(parsedRadii.jewelRadii.length, 12);
    assert.equal(parsedRadii.maxJewelRadius, 1764);

    const topo = parseTreeTopologyFromLua(loaded.text, loaded.treeVersion);
    assert.equal(topo.jewelRadii?.length, 12);
    assert.equal(topo.maxJewelRadius, 1764);

    for (const tier of [
      "small",
      "medium",
      "large",
      "very_large",
      "massive",
      ...CONTROLLED_METAMORPHOSIS_RING_TIERS,
    ] as const) {
      assert.deepEqual(
        resolveJewelRadius(topo, tier),
        JEWEL_RADIUS_SIZES[tier],
        `tier ${tier} must match 1.0 parsed tree_1_0.lua.gz constants`,
      );
    }

    const ringLarge = resolveJewelRadius(topo, "ring_large");
    assert.deepEqual(ringLarge, { inner: 1176, outer: 1428 });

    let totalExactHits = 0;
    let totalLegacyHits = 0;
    for (const [sockStr, expectedIds] of Object.entries(EXPECTED_1_0_SIX_SOCKET_CM_HITS)) {
      const sockId = Number.parseInt(sockStr, 10);
      const sock = topo.nodes.get(sockId);
      if (sock === undefined) {
        assert.fail(`socket #${sockId} must exist in tree_1_0`);
      }

      const hits10: readonly number[] = findNodesInRadius(
        topo,
        sock.x,
        sock.y,
        ringLarge.outer,
        ringLarge.inner,
      )
        .filter((n) => n.isNotable || n.isKeystone || n.isJewelSocket)
        .map((n) => n.nodeId);
      assert.deepEqual(
        hits10,
        expectedIds,
        `socket #${sockId} 1.0 ring_large hits must match exact 26/26 truth`,
      );
      totalExactHits += hits10.length;

      const legacyHits = new Set(
        findNodesInRadius(topo, sock.x, sock.y, 2040, 1680).map((n) => n.nodeId),
      );
      for (const expectedId of expectedIds) {
        if (legacyHits.has(expectedId)) totalLegacyHits += 1;
      }
    }
    assert.equal(totalExactHits, 26);
    assert.equal(totalLegacyHits, 0);
  });

  it("renders distinct Duelist vs Mercenary isSwitchable starting node names and stats", () => {
    const duelistMap = loadTreeVizBaseMap({ className: "Duelist" });
    const mercMap = loadTreeVizBaseMap({ className: "Mercenary" });

    const duelistNotable = duelistMap.nodes.get(11037);
    const mercNotable = mercMap.nodes.get(11037);
    assert.ok(duelistNotable !== undefined && mercNotable !== undefined);
    assert.equal(duelistNotable.isSwitchable, true);
    assert.equal(duelistNotable.name, "Combatant");
    assert.equal(mercNotable.name, "Volatile Catalyst");
    assert.notDeepEqual(duelistNotable.stats, mercNotable.stats);

    const duelistSmall = duelistMap.nodes.get(8092);
    const mercSmall = mercMap.nodes.get(8092);
    assert.equal(duelistSmall?.name, "Melee Damage");
    assert.equal(mercSmall?.name, "Projectile Damage");
  });

  it("handles sentinel 2147483647, negative/out-of-bounds/chord>=2r/non-finite orbits, same-group same-orbit arcs, and ascendancy isolation", () => {
    const orbitRadii = [0, 82, 164, 334, 488, 657, 839, 250, 1076, 1320];

    // Sentinel, out-of-bounds, chord >= 2*r, and non-finite inputs all degrade safely to undefined.
    assert.equal(computeConnectorArc(0, 0, 100, 0, ORBIT_STRAIGHT_SENTINEL, orbitRadii), undefined);
    assert.equal(computeConnectorArc(0, 0, 100, 0, 99, orbitRadii), undefined);
    assert.equal(computeConnectorArc(0, 0, 100, 0, -99, orbitRadii), undefined);
    assert.equal(computeConnectorArc(0, 0, 164, 0, 1, orbitRadii), undefined);
    assert.equal(computeConnectorArc(0, 0, 300, 0, -1, orbitRadii), undefined);
    assert.equal(computeConnectorArc(Number.NaN, 0, 100, 0, 2, orbitRadii), undefined);
    assert.equal(
      computeConnectorArc(0, Number.POSITIVE_INFINITY, 100, 0, 2, orbitRadii),
      undefined,
    );
    assert.equal(computeGroupOrbitArc(Number.NaN, 0, 100, 0, 0, 0, 2, orbitRadii), undefined);
    assert.equal(
      computeGroupOrbitArc(0, 0, 100, 0, Number.NEGATIVE_INFINITY, 0, 2, orbitRadii),
      undefined,
    );

    // Valid positive vs negative orbit -> mirrored centers on opposite sides of the chord.
    const posArc = computeConnectorArc(0, 0, 100, 0, 2, orbitRadii);
    const negArc = computeConnectorArc(0, 0, 100, 0, -2, orbitRadii);
    assert.ok(posArc !== undefined && negArc !== undefined);
    assert.equal(posArc.radius, 164);
    assert.equal(negArc.radius, 164);
    assert.ok(Math.abs(posArc.cx - 50) < 1e-6);
    assert.ok(Math.abs(negArc.cx - 50) < 1e-6);
    assert.ok(posArc.cy < 0 && negArc.cy > 0);
    assert.ok(Math.abs(posArc.cy + negArc.cy) < 1e-6);

    // Full 1.0 tree isolation, same-group same-orbit short arcs, and metadata invariants.
    const baseMap = loadTreeVizBaseMap();
    assert.ok(baseMap.mainNodeIds.length > 4_000);
    assert.ok(baseMap.mainEdges.length > 4_500);
    assert.ok(baseMap.ascendancyIslands.size >= 25);

    for (const id of baseMap.mainNodeIds) {
      const node = baseMap.nodes.get(id);
      assert.ok(node !== undefined);
      assert.equal(node.isAscendancy, false);
      assert.ok(Math.hypot(node.x, node.y) <= MAIN_TREE_MAX_RADIUS);
    }

    let sentinelEdgeCount = 0;
    let negativeOrbitArcCount = 0;
    let sameGroupOrbitZeroArcCount = 0;
    for (const edge of baseMap.mainEdges) {
      const a = baseMap.nodes.get(edge.from);
      const b = baseMap.nodes.get(edge.to);
      assert.notEqual(a?.isHideConnection, true);
      assert.notEqual(b?.isHideConnection, true);
      if (edge.orbit === ORBIT_STRAIGHT_SENTINEL) {
        sentinelEdgeCount += 1;
        assert.equal(edge.arc, undefined);
      }
      if (edge.orbit < 0 && edge.arc !== undefined) {
        negativeOrbitArcCount += 1;
      }
      if (
        edge.orbit === 0 &&
        a !== undefined &&
        b !== undefined &&
        a.groupId >= 0 &&
        a.groupId === b.groupId &&
        a.orbit !== undefined &&
        a.orbit === b.orbit &&
        a.orbit > 0 &&
        a.orbit < baseMap.orbitRadii.length
      ) {
        assert.ok(
          edge.arc !== undefined,
          `same-group same-orbit edge ${edge.from}->${edge.to} must produce a curved short arc`,
        );
        const grp = baseMap.groups.get(a.groupId);
        assert.ok(grp !== undefined);
        assert.ok(Math.abs(edge.arc.cx - grp.x) < 1e-3);
        assert.ok(Math.abs(edge.arc.cy - grp.y) < 1e-3);
        sameGroupOrbitZeroArcCount += 1;
      }
    }
    assert.ok(sentinelEdgeCount > 0);
    assert.ok(negativeOrbitArcCount > 0);
    assert.ok(
      sameGroupOrbitZeroArcCount >= 950,
      `expected >= 950 main-tree same-group same-orbit short arcs, got ${sameGroupOrbitZeroArcCount}`,
    );

    // Count across ascendancy islands as well to verify total ~1,019 same-group arcs.
    let ascSameGroupArcs = 0;
    for (const island of baseMap.ascendancyIslands.values()) {
      for (const edge of island.edges) {
        if (edge.orbit === 0 && edge.arc !== undefined) ascSameGroupArcs += 1;
      }
    }
    assert.ok(sameGroupOrbitZeroArcCount + ascSameGroupArcs >= 1_000);

    const lichSocket = baseMap.nodes.get(17788);
    assert.equal(lichSocket?.containJewelSocket, true);
    assert.equal(lichSocket?.isAscendancy, true);
  });

  it("prioritizes official CN 1.0 dictionary over static small-passive fallback and preserves English for untranslated nodes", () => {
    const cnDict = loadTreeVizCnDictionary();
    // Official CN 1.0 entries take priority over static fallback terms.
    assert.equal(cnDict.lookupSmallPassiveLabel("Rage"), "盛怒");
    assert.equal(cnDict.lookupSmallPassiveLabel("Energy Shield Recharge"), "能量护盾充能");

    const baseMap = loadTreeVizBaseMap();
    const anchor = describeNodeAnchor(baseMap, 58953);
    assert.ok(anchor !== undefined);
    assert.equal(anchor.clockHour, 8);
    assert.equal(anchor.clockLabel, "8点钟");
    assert.equal(anchor.sector, "战士");
    assert.equal(anchor.ring, "中环");
    assert.ok(anchor.summary.startsWith("#58953 · 8点钟·战士中环·近「"));

    const attrNode = [...baseMap.nodes.values()].find(
      (n) => !n.isAscendancy && n.kind === "small" && n.name === "Attribute",
    );
    assert.ok(attrNode !== undefined);
    const attrAnchor = describeNodeAnchor(baseMap, attrNode.nodeId);
    assert.equal(attrAnchor?.smallLabelZh, "属性点");
    assert.ok(attrAnchor?.summary.includes("属性点"));

    const miniLua = `return {
      constants = { orbitRadii = { [1]=0 }, skillsPerOrbit = { [1]=1 } },
      groups = { [1] = { x = -6000, y = 2000 } },
      nodes = {
        [1001] = { name = "Untranslated Synthetic Notable", isNotable = true, group = 1, orbit = 0, orbitIndex = 0, stats = { "+10 to Test" }, connections = {} }
      }
    }`;
    const miniMap = extractTreeVizBaseMapFromLua(miniLua);
    const synthNode = miniMap.nodes.get(1001);
    assert.equal(synthNode?.nameZh, undefined);
    const synthAnchor = describeNodeAnchor(miniMap, 1001);
    assert.equal(synthAnchor?.displayName, "Untranslated Synthetic Notable");

    // Verify tightened public export surface does not leak test-only internals.
    for (const internalName of [
      "computeConnectorArc",
      "escapeInlineJson",
      "escapeXml",
      "layoutCalloutBoxes",
      "extractTreeVizBaseMapFromLua",
      "POE2DB_V7_WS_BYTE",
      "MAX_TREE_VIZ_HTML_BYTES",
    ]) {
      assert.equal(
        Object.hasOwn(analyzerExports, internalName),
        false,
        `internal symbol '${internalName}' must not be publicly exported from @pob4agents/analyzer`,
      );
    }
  });
});
