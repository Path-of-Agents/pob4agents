// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GENESIS_BONUS_ATLAS_NODES,
  loadAtlasStore,
  queryAtlasNodes,
  solveAtlasShortestPath,
  validateAtlasPointCaps,
  validateGenesisPointCaps,
} from "../src/index.js";

describe("@pob4agents/atlas store, connectivity, routing, and point-cap validation", () => {
  const store = loadAtlasStore();

  it("loads all 565 nodes across 3 endgame trees with zero orphan nodes and 47 multi-choice variants", () => {
    assert.equal(store.atlas.nodes.length, 281);
    assert.equal(store.genesis.nodes.length, 248);
    assert.equal(store.masters.nodes.length, 36);
    assert.equal(store.totalNodeCount, 565);
    assert.ok(store.cxCatalog.items.length >= 671);

    const variantNodes = store.atlas.nodes.filter((n) => (n.variants?.length ?? 0) > 0);
    assert.equal(variantNodes.length, 47);

    // Subtree counts match PoE2 1.0 topology
    const countBySub = new Map<string, number>();
    for (const n of store.atlas.nodes) {
      countBySub.set(n.subtree, (countBySub.get(n.subtree) ?? 0) + 1);
    }
    assert.equal(countBySub.get("main"), 81);
    assert.equal(countBySub.get("ritual"), 37);
    assert.equal(countBySub.get("breach"), 33);
    assert.equal(countBySub.get("delirium"), 32);
    assert.equal(countBySub.get("abyss"), 36);
    assert.equal(countBySub.get("incursion"), 37);
    assert.equal(countBySub.get("expedition"), 25);

    // Every non-root Atlas and Genesis node must be reachable from its subtree/branch root (0 orphans)
    const allAtlasNonRoots = store.atlas.nodes.filter((n) => n.kind !== "root").map((n) => n.id);
    const atlasFullPath = solveAtlasShortestPath({
      tree: "atlas",
      bundle: store.atlas,
      targetNodeIds: allAtlasNonRoots,
    });
    assert.deepEqual(atlasFullPath.unreachableTargets, []);

    const allGenesisNonRoots = store.genesis.nodes
      .filter((n) => n.kind !== "root")
      .map((n) => n.id);
    const genesisFullPath = solveAtlasShortestPath({
      tree: "genesis",
      bundle: store.genesis,
      targetNodeIds: allGenesisNonRoots,
    });
    assert.deepEqual(genesisFullPath.unreachableTargets, []);

    // Masters: 12 each for Jado, Doryani, Hilda
    const countByMaster = new Map<string, number>();
    for (const m of store.masters.nodes) {
      countByMaster.set(m.master, (countByMaster.get(m.master) ?? 0) + 1);
    }
    assert.equal(countByMaster.get("jado"), 12);
    assert.equal(countByMaster.get("doryani"), 12);
    assert.equal(countByMaster.get("hilda"), 12);
  });

  it("queries nodes by numeric ID, EN name, CN name, and subtree filter", () => {
    const byId = queryAtlasNodes(store, "49430", { tree: "atlas" });
    assert.equal(byId[0]?.nameEn, "Swamp Mastery");
    assert.equal(byId[0]?.nameCn, "沼泽专精");

    const byCn = queryAtlasNodes(store, "挪用后代", { tree: "genesis" });
    assert.equal(byCn[0]?.numericId, 54649);
    assert.equal(byCn[0]?.nameEn, "Reappropriated Offspring");

    const byMaster = queryAtlasNodes(store, "Mysterious Gifts", { tree: "masters" });
    assert.equal(byMaster[0]?.subtreeOrBranch, "jado");
  });

  it("solves BFS / lightweight Steiner shortest paths with budget and unreachable checks", () => {
    // Route to Swamp Mastery (49430) and Grass Mastery (717) on main Atlas tree
    const res = solveAtlasShortestPath({
      tree: "atlas",
      bundle: store.atlas,
      targetNodeIds: [49430, 717, 999999],
      budget: 20,
    });
    assert.deepEqual(res.unreachableTargets, [999999]);
    assert.ok(res.addedPoints > 0);
    assert.ok(res.addedNodeIds.includes(49430));
    assert.ok(res.addedNodeIds.includes(717));
    assert.equal(res.remainingBudget, 20 - res.addedPoints);
    assert.equal(res.withinBudget, res.addedPoints <= 20);

    // Incremental routing from an already-allocated tree requires 0 extra points for already-taken targets
    const incremental = solveAtlasShortestPath({
      tree: "atlas",
      bundle: store.atlas,
      targetNodeIds: [49430],
      allocatedNodeIds: res.finalNodeIds,
      budget: 5,
    });
    assert.equal(incremental.addedPoints, 0);
    assert.equal(incremental.remainingBudget, 5);
    assert.equal(incremental.withinBudget, true);
  });

  it("validates Atlas subtree point caps (75 main, 8 per league subtree) and excludes roots", () => {
    const mainNodes = store.atlas.nodes.filter((n) => n.subtree === "main");
    const mainRoot = mainNodes.find((n) => n.kind === "root");
    assert.ok(mainRoot !== undefined);
    const mainNonRoots = mainNodes.filter((n) => n.kind !== "root").map((n) => n.id);

    // 75 non-root + root => ok
    const ok75 = validateAtlasPointCaps(store.atlas, [mainRoot.id, ...mainNonRoots.slice(0, 75)]);
    assert.equal(ok75.ok, true);
    assert.equal(ok75.totalSpent, 75);

    // 76 non-root => violation
    const over76 = validateAtlasPointCaps(store.atlas, mainNonRoots.slice(0, 76));
    assert.equal(over76.ok, false);
    assert.ok(over76.violations.some((v) => v.includes("main")));

    // 9 breach non-root => exceeds 8 cap
    const breachNonRoots = store.atlas.nodes
      .filter((n) => n.subtree === "breach" && n.kind !== "root")
      .map((n) => n.id);
    const overBreach = validateAtlasPointCaps(store.atlas, breachNonRoots.slice(0, 9));
    assert.equal(overBreach.ok, false);
    assert.ok(overBreach.violations.some((v) => v.includes("breach")));
  });

  it("computes dynamic Genesis Tree caps from Growing Wealth, Exquisite Design, and Diverse Control", () => {
    const currencyNodes = store.genesis.nodes
      .filter((n) => n.branch === "currency" && n.kind !== "root")
      .map((n) => n.id);
    const amuletNodes = store.genesis.nodes
      .filter((n) => n.branch === "amulet" && n.kind !== "root")
      .map((n) => n.id);
    const ringNodes = store.genesis.nodes
      .filter((n) => n.branch === "ring" && n.kind !== "root")
      .map((n) => n.id);

    // Without Breach Atlas bonuses: 12 Currency exceeds base cap 10
    const baseCheck = validateGenesisPointCaps(store.genesis, currencyNodes.slice(0, 12), []);
    assert.equal(baseCheck.ok, false);
    assert.equal(baseCheck.entries.find((e) => e.id === "currency")?.maxPoints, 10);

    // With Growing Wealth (+5 Currency) => cap 15 -> 12 passes!
    const withGw = validateGenesisPointCaps(store.genesis, currencyNodes.slice(0, 12), [
      GENESIS_BONUS_ATLAS_NODES.growingWealth,
    ]);
    assert.equal(withGw.ok, true);
    assert.equal(withGw.entries.find((e) => e.id === "currency")?.maxPoints, 15);

    // With all 3 bonuses: Currency=17, Amulet=17, Ring=12, Belt=12
    const withAll = validateGenesisPointCaps(
      store.genesis,
      [...currencyNodes.slice(0, 17), ...amuletNodes.slice(0, 17), ...ringNodes.slice(0, 12)],
      [
        GENESIS_BONUS_ATLAS_NODES.growingWealth,
        GENESIS_BONUS_ATLAS_NODES.exquisiteDesign,
        GENESIS_BONUS_ATLAS_NODES.diverseControl,
      ],
    );
    assert.equal(withAll.ok, true);
    assert.equal(withAll.entries.find((e) => e.id === "currency")?.maxPoints, 17);
    assert.equal(withAll.entries.find((e) => e.id === "amulet")?.maxPoints, 17);
    assert.equal(withAll.entries.find((e) => e.id === "ring")?.maxPoints, 12);
    assert.equal(withAll.entries.find((e) => e.id === "belt")?.maxPoints, 12);
  });
});
