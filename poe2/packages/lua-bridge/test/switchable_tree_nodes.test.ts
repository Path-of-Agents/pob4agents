// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, ownValue } from "@pob4agents/core";
import {
  isValidEngineDir,
  loadBundledOrEngineTreeLua,
  locatePoe2Assets,
  parseTreeLuaNodeBlock,
  readTreeLuaNodes,
  resolveEngineRoot,
  resolveSwitchableNodeFields,
  type TreeLuaNode,
} from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

function loadBundledTreeNodes(): ReadonlyMap<number, TreeLuaNode> {
  const loaded = loadBundledOrEngineTreeLua({ preferBundled: true });
  assert.ok(loaded !== null, "bundled tree_1_0.lua.gz must be discoverable");
  const byId = new Map<number, TreeLuaNode>();
  for (const nd of readTreeLuaNodes(loaded.text)) {
    byId.set(nd.id, nd);
  }
  return byId;
}

describe("@pob4agents/lua-bridge switchable start and ascendancy nodes (real tree_1_0.lua.gz)", () => {
  const nodesById = loadBundledTreeNodes();

  it("preserves all 6 shared ClassStart pairs and parses structured classOptions for every isSwitchable node", () => {
    const expectedStarts: ReadonlyArray<readonly [number, readonly string[]]> = [
      [50986, ["Duelist", "Mercenary"]],
      [44683, ["Monk", "Shadow"]],
      [47175, ["Marauder", "Warrior"]],
      [50459, ["Huntress", "Ranger"]],
      [54447, ["Sorceress", "Witch"]],
      [61525, ["Druid", "Templar"]],
    ];
    for (const [id, expectedClasses] of expectedStarts) {
      const start = nodesById.get(id);
      assert.ok(start !== undefined, `missing ClassStart node #${id}`);
      assert.equal(start.hasClassesStart, true);
      assert.deepEqual([...start.classesStart].sort(), [...expectedClasses].sort());
    }

    const switchableNodes = [...nodesById.values()].filter((n) => n.isSwitchable);
    assert.equal(switchableNodes.length, 175);
    const seenKeys = new Set<string>();
    for (const nd of switchableNodes) {
      assert.ok(
        nd.classOptions !== undefined && nd.classOptions.size > 0,
        `switchable node #${nd.id} must have non-empty classOptions`,
      );
      for (const k of nd.classOptions.keys()) {
        seenKeys.add(k);
      }
    }
    assert.deepEqual([...seenKeys].sort(), [
      "Abyssal Lich",
      "Druid",
      "Duelist",
      "Huntress",
      "Shadow",
      "Warrior",
      "Witch",
    ]);
  });

  it("resolves Duelist vs Mercenary starting nodes (#59915, #2455, #44605, #41210)", () => {
    const cases: ReadonlyArray<{
      readonly id: number;
      readonly duelistName: string;
      readonly duelistStat: string;
      readonly mercName: string;
      readonly mercStat: string;
    }> = [
      {
        id: 59915,
        duelistName: "Attack Damage",
        duelistStat: "10% increased Attack Damage",
        mercName: "Projectile Damage",
        mercStat: "10% increased Projectile Damage",
      },
      {
        id: 2455,
        duelistName: "Attack Damage",
        duelistStat: "8% increased Attack Damage",
        mercName: "Projectile Damage",
        mercStat: "8% increased Projectile Damage",
      },
      {
        id: 44605,
        duelistName: "Guts and Glory",
        duelistStat: "15% increased Attack Damage",
        mercName: "Remorseless",
        mercStat: "15% increased Projectile Damage",
      },
      {
        id: 41210,
        duelistName: "Armed to the Teeth",
        duelistStat: "15% increased Melee Damage",
        mercName: "Ricochet",
        mercStat: "15% increased Projectile Damage",
      },
    ];

    for (const tc of cases) {
      const nd = nodesById.get(tc.id);
      assert.ok(nd !== undefined, `missing node #${tc.id}`);
      assert.equal(nd.isSwitchable, true);
      assert.ok(
        nd.optionStats?.includes(tc.duelistStat),
        `optionStats should include ${tc.duelistStat}`,
      );

      const duelist = resolveSwitchableNodeFields(nd, { className: "Duelist" });
      assert.equal(duelist.switched, true);
      assert.equal(duelist.name, tc.duelistName);
      assert.ok(duelist.stats.includes(tc.duelistStat));
      assert.ok(duelist.optionId !== undefined && duelist.optionId > 0);

      const merc = resolveSwitchableNodeFields(nd, { className: "Mercenary" });
      assert.equal(merc.switched, false);
      assert.equal(merc.name, tc.mercName);
      assert.ok(merc.stats.includes(tc.mercStat));
    }
  });

  it("resolves other shared-start pairs (Shadow/Monk, Witch/Sorceress) and Abyssal Lich ascendancy overrides", () => {
    const shadowNotable = nodesById.get(7344);
    assert.ok(shadowNotable !== undefined);
    assert.equal(
      resolveSwitchableNodeFields(shadowNotable, { className: "Shadow" }).name,
      "Reaping",
    );
    assert.equal(
      resolveSwitchableNodeFields(shadowNotable, { className: "Monk" }).name,
      "Life from Death",
    );

    const witchNotable = nodesById.get(3823);
    assert.ok(witchNotable !== undefined);
    assert.equal(
      resolveSwitchableNodeFields(witchNotable, { className: "Witch" }).name,
      "Power of the Dead",
    );
    assert.equal(
      resolveSwitchableNodeFields(witchNotable, { className: "Sorceress" }).name,
      "Elemental Force",
    );

    const kulemak = nodesById.get(2516);
    assert.ok(kulemak !== undefined);
    const asAbyssal = resolveSwitchableNodeFields(kulemak, {
      className: "Witch",
      ascendClassName: "Abyssal Lich",
    });
    assert.equal(asAbyssal.switched, true);
    assert.equal(asAbyssal.name, "Steward of Kulemak");
    assert.equal(asAbyssal.ascendancyName, "Abyssal Lich");
    assert.ok(asAbyssal.stats.some((s) => s.includes("Abyssal Apparition")));

    const asLich = resolveSwitchableNodeFields(kulemak, {
      className: "Witch",
      ascendClassName: "Lich",
    });
    assert.equal(asLich.switched, false);
    assert.equal(asLich.name, "Price of Power");
    assert.equal(asLich.ascendancyName, "Lich");

    // All 6 Abyssal Lich nodes that omit name/stats inherit base fields via PassiveTree __index.
    for (const inheritedId of [59, 17788, 23710, 28431, 33570, 58932]) {
      const inherited = nodesById.get(inheritedId);
      assert.ok(inherited !== undefined, `missing Abyssal Lich inherited node #${inheritedId}`);
      const opt = inherited.classOptions?.get("Abyssal Lich");
      assert.ok(opt !== undefined, `missing Abyssal Lich option on #${inheritedId}`);
      assert.equal(opt.name, undefined);
      assert.equal(opt.stats, undefined);
      const inheritedRes = resolveSwitchableNodeFields(inherited, {
        className: "Witch",
        ascendClassName: "Abyssal Lich",
      });
      assert.equal(inheritedRes.switched, true);
      assert.equal(inheritedRes.name, inherited.name);
      assert.equal(inheritedRes.ascendancyName, "Abyssal Lich");
      assert.deepEqual(inheritedRes.stats, inherited.stats);
    }
  });

  it("matches PassiveSpec.lua precedence (className before ascendClassName) and resists prototype keys", () => {
    const dual = parseTreeLuaNodeBlock(
      99901,
      `name="BaseNode",isSwitchable=true,stats={[1]="+1 Base"},options={Duelist={id=1,name="ClassWin",stats={[1]="+2 Class"}},["Master at Arms"]={id=2,name="AscWin",stats={[1]="+3 Asc"}}}`,
    );
    const both = resolveSwitchableNodeFields(dual, {
      className: "Duelist",
      ascendClassName: "Master at Arms",
    });
    assert.equal(both.name, "ClassWin");
    assert.deepEqual(both.stats, ["+2 Class"]);

    const ascOnly = resolveSwitchableNodeFields(dual, {
      className: "Mercenary",
      ascendClassName: "Master at Arms",
    });
    assert.equal(ascOnly.name, "AscWin");
    assert.deepEqual(ascOnly.stats, ["+3 Asc"]);

    const startNode = nodesById.get(59915);
    assert.ok(startNode !== undefined);
    for (const evil of ["__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"]) {
      const r = resolveSwitchableNodeFields(startNode, {
        className: evil,
        ascendClassName: evil,
      });
      assert.equal(r.switched, false);
      assert.equal(r.name, "Projectile Damage");
      assert.deepEqual(r.stats, ["10% increased Projectile Damage"]);
    }
    assert.equal(Object.hasOwn(Object.prototype, "Duelist"), false);
  });
});

const engineRoot = resolveEngineRoot(undefined, { env: process.env });
const hasLocalEngine = isValidEngineDir(engineRoot);

describe("@pob4agents/lua-bridge tree_topology_kernel spec.nodes precedence (LuaJIT)", () => {
  it("prefers active spec.nodes over raw tree.nodes, preserves Abyssal Lich ascendancyName, reflects in-place mutations, and falls back when spec is absent", {
    skip: !hasLocalEngine,
  }, () => {
    const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-switchable-topo-"));
    try {
      const luaDir = locatePoe2Assets().luaDir.replaceAll("\\", "/");
      const body = `
local base_tree = {
  groups = {},
  nodes = {
    [50986] = { dn = "DUELIST", type = "ClassStart", classesStart = { "Mercenary", "Duelist" }, x = 0, y = 0, sd = {}, linkedId = { 59915 } },
    [59915] = { dn = "Projectile Damage", type = "Normal", isSwitchable = true, x = 10, y = 0, sd = { "10% increased Projectile Damage" }, linkedId = { 50986, 44605 } },
    [44605] = { dn = "Remorseless", type = "Notable", isNotable = true, isSwitchable = true, x = 20, y = 0, sd = { "15% increased Projectile Damage" }, linkedId = { 59915 } },
    [2516] = {
      dn = "Price of Power", type = "Notable", isNotable = true, isSwitchable = true,
      ascendancyName = "Lich", x = 30, y = 0, sd = { "+1 to Maximum Power Charges" }, linkedId = {},
      options = { ["Abyssal Lich"] = { ascendancyName = "Abyssal Lich", id = 11705, dn = "Steward of Kulemak", sd = { "Damaging Spells consume a Power Charge if able to trigger Abyssal Apparition" } } },
    },
    [59] = {
      dn = "Incessant Cacophony", type = "Notable", isNotable = true, isSwitchable = true,
      ascendancyName = "Lich", x = 40, y = 0, sd = { "Curses have infinite Duration" }, linkedId = {},
      options = { ["Abyssal Lich"] = { ascendancyName = "Abyssal Lich" } },
    },
  },
}
local duelist_spec_nodes = {
  [50986] = base_tree.nodes[50986],
  [59915] = { dn = "Attack Damage", type = "Normal", isSwitchable = true, x = 10, y = 0, sd = { "10% increased Attack Damage" }, linkedId = { 50986, 44605 } },
  [44605] = { dn = "Guts and Glory", type = "Notable", isNotable = true, isSwitchable = true, x = 20, y = 0, sd = { "15% increased Attack Damage" }, linkedId = { 59915 } },
  [2516] = base_tree.nodes[2516],
  [59] = base_tree.nodes[59],
}
local active_build = {
  spec = {
    treeVersion = "1_0",
    tree = base_tree,
    curClassName = "Duelist",
    curAscendClassName = "None",
    nodes = duelist_spec_nodes,
  },
}
_G.latestTreeVersion = "1_0"
_G.launch = { main = { tree = { ["1_0"] = base_tree } } }
package.loaded.pob_host = {
  get_build = function() return active_build end,
}
local ttk = dofile(${JSON.stringify(`${luaDir}/tree_topology_kernel.lua`)})
local duelist_res = ttk.rpc_handlers.get_tree_topology({})

-- In-place mutation on the SAME spec and spec.nodes table references (e.g. SwitchAttributeNode / ReplaceNode):
duelist_spec_nodes[59915].dn = "Strength"
duelist_spec_nodes[59915].sd = { "+5 to Strength" }
local mutated_res = ttk.rpc_handlers.get_tree_topology({})

-- Abyssal Lich spec where PassiveSpec:ReplaceNode copies dn/sd onto spec.nodes[id] but leaves
-- ascendancyName inherited from base tree.nodes[id] ("Lich") via metatable:
local abyssal_node_2516 = setmetatable({
  dn = "Steward of Kulemak",
  sd = { "Damaging Spells consume a Power Charge if able to trigger Abyssal Apparition" },
}, { __index = base_tree.nodes[2516] })
local abyssal_node_59 = setmetatable({}, { __index = base_tree.nodes[59] })
active_build = {
  spec = {
    treeVersion = "1_0",
    tree = base_tree,
    curClassName = "Witch",
    curAscendClassName = "Abyssal Lich",
    nodes = {
      [50986] = base_tree.nodes[50986],
      [59915] = base_tree.nodes[59915],
      [44605] = base_tree.nodes[44605],
      [2516] = abyssal_node_2516,
      [59] = abyssal_node_59,
    },
  },
}
local abyssal_res = ttk.rpc_handlers.get_tree_topology({})

-- Switch to Mercenary on the SAME base_tree reference:
active_build = {
  spec = {
    treeVersion = "1_0",
    tree = base_tree,
    curClassName = "Mercenary",
    curAscendClassName = "None",
    nodes = base_tree.nodes,
  },
}
local merc_res = ttk.rpc_handlers.get_tree_topology({})

-- No active build/spec: must safely fall back to tree.nodes and still emit classStartFor + switchable.
active_build = nil
local fallback_res = ttk.rpc_handlers.get_tree_topology({ version = "1_0" })

local function by_id(payload)
  local out = {}
  for _, nd in ipairs(payload.nodes or {}) do
    out[tostring(nd.id)] = {
      name = nd.name,
      stats = nd.stats,
      ascendancyName = nd.ascendancyName,
      switchable = nd.switchable,
      classStartFor = nd.classStartFor,
    }
  end
  return out
end

io.stdout:write(dkjson.encode({
  duelist = by_id(duelist_res),
  mutated = by_id(mutated_res),
  abyssal = by_id(abyssal_res),
  mercenary = by_id(merc_res),
  fallback = by_id(fallback_res),
}), "\\n")
io.stdout:flush()
`;
      const res = runLuajitHarness(engineRoot, tmpRuntime, "switchable-topo", body);
      const duelist = ownValue(res, "duelist");
      const mutated = ownValue(res, "mutated");
      const abyssal = ownValue(res, "abyssal");
      const mercenary = ownValue(res, "mercenary");
      const fallback = ownValue(res, "fallback");
      assert.ok(
        isRecord(duelist) &&
          isRecord(mutated) &&
          isRecord(abyssal) &&
          isRecord(mercenary) &&
          isRecord(fallback),
      );

      const dStart = ownValue(duelist, "50986");
      const dFirst = ownValue(duelist, "59915");
      const dNotable = ownValue(duelist, "44605");
      assert.ok(isRecord(dStart) && isRecord(dFirst) && isRecord(dNotable));
      assert.deepEqual(ownValue(dStart, "classStartFor"), ["Duelist", "Mercenary"]);
      assert.equal(ownValue(dStart, "switchable"), false);
      assert.equal(ownValue(dFirst, "name"), "Attack Damage");
      assert.deepEqual(ownValue(dFirst, "stats"), ["10% increased Attack Damage"]);
      assert.equal(ownValue(dFirst, "switchable"), true);
      assert.equal(ownValue(dNotable, "name"), "Guts and Glory");
      assert.equal(ownValue(dNotable, "switchable"), true);

      const mutFirst = ownValue(mutated, "59915");
      assert.ok(isRecord(mutFirst));
      assert.equal(ownValue(mutFirst, "name"), "Strength");
      assert.deepEqual(ownValue(mutFirst, "stats"), ["+5 to Strength"]);

      const ab2516 = ownValue(abyssal, "2516");
      const ab59 = ownValue(abyssal, "59");
      assert.ok(isRecord(ab2516) && isRecord(ab59));
      assert.equal(ownValue(ab2516, "name"), "Steward of Kulemak");
      assert.equal(ownValue(ab2516, "ascendancyName"), "Abyssal Lich");
      assert.equal(ownValue(ab59, "name"), "Incessant Cacophony");
      assert.equal(ownValue(ab59, "ascendancyName"), "Abyssal Lich");

      const mFirst = ownValue(mercenary, "59915");
      const mNotable = ownValue(mercenary, "44605");
      assert.ok(isRecord(mFirst) && isRecord(mNotable));
      assert.equal(ownValue(mFirst, "name"), "Projectile Damage");
      assert.equal(ownValue(mNotable, "name"), "Remorseless");

      const fStart = ownValue(fallback, "50986");
      const fFirst = ownValue(fallback, "59915");
      assert.ok(isRecord(fStart) && isRecord(fFirst));
      assert.deepEqual(ownValue(fStart, "classStartFor"), ["Duelist", "Mercenary"]);
      assert.equal(ownValue(fFirst, "name"), "Projectile Damage");
      assert.equal(ownValue(fFirst, "switchable"), true);
    } finally {
      fs.rmSync(tmpRuntime, { recursive: true, force: true });
    }
  });
});
