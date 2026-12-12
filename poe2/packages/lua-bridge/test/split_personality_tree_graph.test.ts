// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  findDisconnectedPassiveNodes,
  parsePassiveNamesByStringIdFromLua,
  parseTreeGraphFromLua,
} from "@pob4agents/lua-bridge";

const SPLIT_PERSONALITY_TREE_LUA = `
return {
  classes = {
    [4] = { name = "Shadow", ascendancies = {} },
    [9] = { name = "Mercenary", ascendancies = { [3] = { name = "Gemling Legionnaire", id = "Mercenary3" } } },
  },
  nodes = {
    [50986] = { name = "Mercenary Start", classesStart = { "Duelist", "Mercenary" }, connections = { { id = 50987, orbit = 0 } } },
    [50987] = { name = "Mercenary Branch", connections = { { id = 50986, orbit = 0 } } },
    [44683] = { name = "Shadow Start", classesStart = { "Shadow", "Monk" }, connections = { { id = 10364, orbit = 0 } } },
    [10364] = { name = "Attack Damage", connections = { { id = 44683, orbit = 0 }, { id = 55342, orbit = 0 } } },
    [55342] = { name = "Attribute", connections = { { id = 10364, orbit = 0 }, { id = 32671, orbit = 0 } } },
    [32671] = { name = "Jewel Socket", isJewelSocket = true, connections = { { id = 55342, orbit = 0 } } },
    [57242] = { name = "Disconnected Jewel Socket", isJewelSocket = true, connections = { { id = 52993, orbit = 0 } } },
    [52993] = { name = "Isolated Node", connections = { { id = 57242, orbit = 0 } } },
    [59451] = {
      name = "Withering Disintegration",
      isKeystone = true,
      stringId = "passive_keystone_withering_disintegration",
      connections = {},
    },
    [41234] = {
      name = "Augmented Flesh",
      isNotable = true,
      stringId = "passive_notable_augmented_flesh",
      connections = {},
    },
  },
}
`;

describe("Split Personality alternate class start graph connectivity", () => {
  it("retains nodes connected only through an active Split Personality alternate class start", () => {
    const graph = parseTreeGraphFromLua(SPLIT_PERSONALITY_TREE_LUA);
    const res = findDisconnectedPassiveNodes([10364, 55342, 32671], graph, {
      className: "Mercenary",
      classId: 9,
      ascendClassName: "Gemling Legionnaire",
      alternateClassStarts: [{ socketNodeId: 32671, className: "Shadow" }],
    });
    assert.equal(res.disconnectedNodesDropped, 0);
    assert.deepEqual(res.droppedNodeIds, []);
  });

  it("prunes alternate class start via fixed-point when its jewel socket is itself unreachable", () => {
    const graph = parseTreeGraphFromLua(SPLIT_PERSONALITY_TREE_LUA);
    const res = findDisconnectedPassiveNodes([10364, 55342, 52993, 57242], graph, {
      className: "Mercenary",
      classId: 9,
      ascendClassName: "Gemling Legionnaire",
      alternateClassStarts: [{ socketNodeId: 57242, className: "Shadow" }],
    });
    assert.equal(res.disconnectedNodesDropped, 4);
    assert.deepEqual(res.droppedNodeIds, [10364, 52993, 55342, 57242]);
  });

  it("extracts Keystone and Notable names by stringId and compact aliases from tree.lua", () => {
    const bySid = parsePassiveNamesByStringIdFromLua(SPLIT_PERSONALITY_TREE_LUA);
    assert.equal(
      bySid.get("passive_keystone_withering_disintegration"),
      "Withering Disintegration",
    );
    assert.equal(bySid.get("passive_keystone_witheringdisintegration"), "Withering Disintegration");
    assert.equal(bySid.get("passive_notable_augmented_flesh"), "Augmented Flesh");
    assert.equal(bySid.get("deliriumanoint_augmentedflesh"), "Augmented Flesh");
  });
});
