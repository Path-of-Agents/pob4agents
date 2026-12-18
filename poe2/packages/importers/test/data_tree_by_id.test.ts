// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import {
  buildTreeDisconnectedWsContext,
  formatTreeDisconnectedWarning,
  queryGameData,
} from "../src/index.js";

const ASSETS_DIR = locatePoe2Assets().assetsRoot;

describe("@pob4agents/importers data tree --id lookup and [tree-disconnected] formatting", () => {
  it("looks up real tree_1_0.lua.gz nodes by ID preserving first-seen dedupe order, WS eligibility, and undirected neighbors", () => {
    // 50986=DUELIST start, 62386=Master at Arms asc start, 56910=Battle-hardened notable,
    // 9085=Crimson Assault keystone, 11753=Jewel Socket, 17788=Crystalline Phylactery (containJewelSocket),
    // 34566=Traditions of Combat (isMultipleChoice), 3663=Kaom's Blessing (isBlighted), 999999=missing
    const ids = [56910, 50986, 56910, 62386, 9085, 11753, 17788, 34566, 3663, 999999];
    const res = queryGameData("tree", "", {
      assetsDir: ASSETS_DIR,
      treeNodeIds: ids,
      includeNeighbors: true,
      preferBundledTree: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.kind, "tree");
    assert.deepEqual(res.missingNodeIds, [999999]);
    // Preserves first-seen deduplicated order (second 56910 removed)
    assert.deepEqual(
      res.items.map((it) => it.nodeId),
      [56910, 50986, 62386, 9085, 11753, 17788, 34566, 3663],
    );

    const byId = new Map(res.items.map((it) => [Number(it.nodeId), it]));
    const notable = byId.get(56910);
    assert.equal(notable?.name, "Battle-hardened");
    assert.equal(notable?.entryType, "notable");
    assert.equal(notable?.weaponSetEligible, true);
    assert.ok(Array.isArray(notable?.neighbors) && notable.neighbors.length > 0);

    assert.equal(byId.get(50986)?.entryType, "class_start");
    assert.equal(byId.get(50986)?.weaponSetEligible, false);
    assert.equal(byId.get(50986)?.weaponSetIneligibleReason, "class_start");

    assert.equal(byId.get(62386)?.entryType, "ascendancy_start");
    assert.equal(byId.get(62386)?.ascendancyName, "Master at Arms");
    assert.equal(byId.get(62386)?.weaponSetEligible, false);

    assert.equal(byId.get(9085)?.entryType, "keystone");
    assert.equal(byId.get(9085)?.weaponSetEligible, false);
    assert.equal(byId.get(9085)?.weaponSetIneligibleReason, "keystone");

    assert.equal(byId.get(11753)?.entryType, "jewel_socket");
    assert.equal(byId.get(11753)?.weaponSetEligible, false);
    assert.equal(byId.get(11753)?.weaponSetIneligibleReason, "jewel_socket");

    assert.equal(byId.get(17788)?.weaponSetEligible, false);
    assert.equal(byId.get(34566)?.weaponSetEligible, false);
    assert.equal(byId.get(3663)?.weaponSetEligible, false);
    assert.equal(byId.get(3663)?.weaponSetIneligibleReason, "anoint_only");
  });

  it("formats [tree-disconnected] warnings with exact dropped IDs (up to 20 + overflow) and WS context", () => {
    const xml = `<PathOfBuilding2><Tree activeSpec="1"><Spec nodes="1,2,101,102,201"><WeaponSet1 nodes="101,102"/><WeaponSet2 nodes="201"/></Spec></Tree></PathOfBuilding2>`;
    const wsCtx = buildTreeDisconnectedWsContext(xml, [101, 201, 999]);
    assert.deepEqual(wsCtx, { ws1Dropped: [101], ws2Dropped: [201] });

    const msg = formatTreeDisconnectedWarning(10, 7, [101, 201, 999], wsCtx);
    assert.ok(msg.includes("[tree-disconnected] 3 passive node(s)"), msg);
    assert.ok(msg.includes("dropped: [101, 201, 999]"), msg);
    assert.ok(msg.includes("WS1: [101]; WS2: [201]"), msg);

    const many = Array.from({ length: 25 }, (_, i) => i + 1);
    const truncated = formatTreeDisconnectedWarning(50, 25, many);
    assert.ok(
      truncated.includes(
        "dropped: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, +5 more]",
      ),
      truncated,
    );
  });

  it("preserves reverse undirected neighbors when both endpoints of a one-way tree.lua edge are queried together", () => {
    // In tree_1_0.lua.gz, #13030 (Faster Ailments) has a one-way connection to #55 (Fast Acting Toxins).
    const res = queryGameData("tree", "", {
      assetsDir: ASSETS_DIR,
      treeNodeIds: [55, 13030],
      includeNeighbors: true,
      preferBundledTree: true,
    });
    assert.equal(res.ok, true);
    const byId = new Map(res.items.map((it) => [Number(it.nodeId), it]));
    const n55 = byId.get(55);
    const n13030 = byId.get(13030);
    assert.equal(n55?.weaponSetEligible, true, JSON.stringify(n55));
    assert.equal(n13030?.weaponSetEligible, true, JSON.stringify(n13030));
    const nb55 = Array.isArray(n55?.neighbors)
      ? n55.neighbors.map((x) =>
          typeof x === "object" && x !== null && "nodeId" in x ? Number(x.nodeId) : 0,
        )
      : [];
    const nb13030 = Array.isArray(n13030?.neighbors)
      ? n13030.neighbors.map((x) =>
          typeof x === "object" && x !== null && "nodeId" in x ? Number(x.nodeId) : 0,
        )
      : [];
    assert.ok(nb55.includes(13030), `Expected 13030 in #55 neighbors, got ${JSON.stringify(nb55)}`);
    assert.ok(
      nb13030.includes(55),
      `Expected 55 in #13030 neighbors, got ${JSON.stringify(nb13030)}`,
    );
  });
});
