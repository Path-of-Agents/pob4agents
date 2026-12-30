// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

function resolveLiveEngineDir(): string {
  const envCandidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  const defaultCandidates: string[] = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      defaultCandidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    defaultCandidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME?.trim() ?? "";
    if (xdgData.length > 0) {
      defaultCandidates.push(path.join(xdgData, APP_DIR_NAME, "engine"));
    }
    defaultCandidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of [...envCandidates, ...defaultCandidates]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

const RANGER_60735_NODES = [
  50459, 13828, 1140, 15507, 48401, 61312, 21280, 30047, 18882, 29941, 28268, 61104, 60735,
] as const;

// Monk path to socket 61834 with 63659 & 37688 allocated and 27417 unallocated (to test notable_batch_eval)
const MONK_61834_BASE = [
  44683, 10364, 55342, 17248, 53960, 8975, 61196, 56045, 11604, 17088, 16387, 51741, 57821, 31765,
  59538, 34912, 4664, 43938, 37688, 34449, 27834, 63659, 61834,
] as const;

const HEROIC_TRAGEDY_5998_RAW = `Rarity: UNIQUE
Heroic Tragedy
Timeless Jewel
Limited to: 1 Historic
Radius: Very Large
Implicits: 0
Remembrancing 5998 songworthy deeds by the line of Olroth
Passives in radius are Conquered by the Kalguur
Historic`;

const UNDYING_HATE_8205_RAW = `Rarity: UNIQUE
Undying Hate
Timeless Jewel
Limited to: 1 Historic
Radius: Very Large
Implicits: 0
Glorifying the defilement of 8205 souls in tribute to Amanamu
Passives in radius are Conquered by the Abyssals
One Conquered Notable Passive Skill becomes Grand Tribute
One Conquered Notable Passive Skill becomes Ephemeral Contact
Historic`;

const PLAIN_RUBY_RAW = `Rarity: RARE
Plain Control Ruby
Ruby
Implicits: 0
+10 to Strength`;

function makeRangerHeroicXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="2" ascendClassId="0" nodes="${RANGER_60735_NODES.join(",")}">
      <Sockets><Socket nodeId="60735" itemId="3"/></Sockets>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Bow Shot" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Bow
Shortbow
Implicits: 0
Adds 10 to 20 Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Test Robe
Tattered Robe
Implicits: 0
+100 to maximum Energy Shield
</Item>
    <Item id="3">${HEROIC_TRAGEDY_5998_RAW}
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
      <Slot name="Jewel 60735" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

function makeMonkDualHistoricXml(nodes: readonly number[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Monk" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="10" ascendClassId="0" nodes="${nodes.join(",")}">
      <Overrides><AttributeOverride strNodes="59538" dexNodes="" intNodes=""/></Overrides>
      <Sockets>
        <Socket nodeId="61834" itemId="3"/>
        <Socket nodeId="60735" itemId="4"/>
      </Sockets>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Quarterstaff Strike" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Staff
Wrapped Quarterstaff
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <Item id="3">${UNDYING_HATE_8205_RAW}
</Item>
    <Item id="4">${HEROIC_TRAGEDY_5998_RAW}
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Jewel 61834" itemId="3"/>
      <Slot name="Jewel 60735" itemId="4"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

function makeMonkUndyingXml(nodes: readonly number[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Monk" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="10" ascendClassId="0" nodes="${nodes.join(",")}">
      <Overrides><AttributeOverride strNodes="59538" dexNodes="" intNodes=""/></Overrides>
      <Sockets><Socket nodeId="61834" itemId="3"/></Sockets>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Quarterstaff Strike" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Staff
Wrapped Quarterstaff
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <Item id="3">${UNDYING_HATE_8205_RAW}
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Jewel 61834" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

function readNum(res: Readonly<Record<string, unknown>>, key: string): number {
  const bag = isRecord(res.stats) ? res.stats : res;
  const v = ownValue(bag, key);
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function findNodeRow(
  res: Readonly<Record<string, unknown>>,
  nodeId: number,
): Readonly<Record<string, unknown>> | null {
  const nodes = ownValue(res, "nodes");
  if (!Array.isArray(nodes)) return null;
  for (const item of nodes) {
    if (isRecord(item) && ownValue(item, "id") === nodeId) {
      return item;
    }
  }
  return null;
}

function readOverride(
  treeState: Readonly<Record<string, unknown>>,
  nodeId: number,
): Readonly<Record<string, unknown>> | null {
  const overrides = ownValue(treeState, "overrides");
  if (!isRecord(overrides)) return null;
  const row = ownValue(overrides, String(nodeId));
  return isRecord(row) ? row : null;
}

describe("PoE2 Timeless Jewel Lua kernel integration (notable_batch_eval, tree_topology, node_power, compare_slots)", () => {
  it("preserves recipe/originalName/conquered/desecrated in notable_batch_eval and tree_topology_kernel, and refreshes Timeless sockets in node_power_kernel", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-kernels-uh-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "timeless_kernels_uh",
    });
    await client.start();
    try {
      await client.call(
        "import_code",
        { code: xmlToShareCode(makeMonkUndyingXml(MONK_61834_BASE)), mode: "replace" },
        30_000,
      );

      // 1. notable_batch_eval: unallocated conquered notable 27417 (Mystic Brew <- Explosives Expert)
      // keeps anointable=true (original recipe preserved), originalName, and conquered=true.
      const batch = await client.call(
        "eval_unallocated_notables",
        { nodeIds: [27417], anointableOnly: true, skipEHP: true, skipTranslate: true },
        30_000,
      );
      const row27417 = findNodeRow(batch, 27417);
      assert.ok(
        row27417 !== null,
        "conquered unallocated notable 27417 must survive anointableOnly",
      );
      assert.equal(ownValue(row27417, "name"), "Mystic Brew");
      assert.equal(ownValue(row27417, "originalName"), "Explosives Expert");
      assert.equal(ownValue(row27417, "conquered"), true);
      assert.equal(ownValue(row27417, "desecrated"), undefined);
      assert.equal(ownValue(row27417, "anointable"), true);

      // 2. tree_topology_kernel: exposes conquerorType, desecrated, and originalName
      const topo = await client.call("get_tree_topology", { version: "1_0" }, 30_000);
      const t61834 = findNodeRow(topo, 61834);
      const t63659 = findNodeRow(topo, 63659);
      const t37688 = findNodeRow(topo, 37688);
      const t27417 = findNodeRow(topo, 27417);
      assert.ok(t61834 !== null && ownValue(t61834, "conquerorType") === "abyss");
      assert.ok(t63659 !== null);
      assert.equal(ownValue(t63659, "name"), "Grand Tribute");
      assert.equal(ownValue(t63659, "originalName"), "Clever Construction");
      assert.equal(ownValue(t63659, "conquerorType"), "abyss");
      assert.equal(ownValue(t63659, "desecrated"), true);
      assert.ok(t37688 !== null);
      assert.equal(ownValue(t37688, "name"), "Ephemeral Contact");
      assert.equal(ownValue(t37688, "originalName"), "Devastating Devices");
      assert.equal(ownValue(t37688, "desecrated"), true);
      assert.ok(t27417 !== null);
      assert.equal(ownValue(t27417, "name"), "Mystic Brew");
      assert.equal(ownValue(t27417, "originalName"), "Explosives Expert");
      assert.equal(ownValue(t27417, "desecrated"), undefined);

      // 3. node_power_kernel toggle_isolated_node on Timeless socket 61834:
      // toggling OFF clears conquest/desecration/Tribute; toggling back ON restores everything losslessly.
      const baseTribute = readNum(await client.call("get_stats", {}, 15_000), "Tribute");
      assert.equal(baseTribute, 28, "1 attr (3) + 5 small (25) = 28 Tribute");

      const offRes = await client.call("toggle_isolated_node", { id: 61834 }, 15_000);
      assert.equal(ownValue(offRes, "allocated"), false);
      const offTribute = readNum(await client.call("get_stats", {}, 15_000), "Tribute");
      assert.equal(offTribute, 0, "toggling off Timeless socket 61834 must clear Tribute -> 0");
      const offTree = await client.call("get_tree_state", {}, 15_000);
      assert.equal(
        readOverride(offTree, 63659),
        null,
        "63659 must no longer be conquered when 61834 is off",
      );

      const onRes = await client.call("toggle_isolated_node", { id: 61834 }, 15_000);
      assert.equal(ownValue(onRes, "allocated"), true);
      const restoredTribute = readNum(await client.call("get_stats", {}, 15_000), "Tribute");
      assert.equal(restoredTribute, baseTribute, "re-enabling 61834 must restore exact Tribute");
      const onTree = await client.call("get_tree_state", {}, 15_000);
      assert.equal(ownValue(readOverride(onTree, 63659) ?? {}, "name"), "Grand Tribute");
      assert.equal(ownValue(readOverride(onTree, 37688) ?? {}, "name"), "Ephemeral Contact");
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("evaluates Timeless socket delta in eval_isolated_node and routes compare_slots_kernel through CoW with zero baseline drift", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-kernels-ht-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "timeless_kernels_ht",
    });
    await client.start();
    try {
      await client.call(
        "import_code",
        { code: xmlToShareCode(makeRangerHeroicXml()), mode: "replace" },
        30_000,
      );
      const baseStats = await client.call("get_stats", {}, 15_000);
      const baseEs = readNum(baseStats, "EnergyShield");
      const baseLightRes = readNum(baseStats, "LightningResist");
      assert.equal(baseEs, 179);
      assert.equal(baseLightRes, -50);

      // 1. eval_isolated_node on Timeless socket 60735 reflects exact conquered notable ES/Res loss & zero leak
      const iso = await client.call("eval_isolated_node", { id: 60735 }, 15_000);
      const beforeSnap = ownValue(iso, "before");
      const afterSnap = ownValue(iso, "after");
      const deltaSnap = ownValue(iso, "delta");
      assert.ok(isRecord(beforeSnap) && isRecord(afterSnap) && isRecord(deltaSnap));
      assert.equal(ownValue(beforeSnap, "energyShield"), 179);
      assert.equal(ownValue(afterSnap, "energyShield"), 128);
      assert.equal(ownValue(deltaSnap, "energyShield"), -51);
      assert.equal(ownValue(afterSnap, "lightningResist"), -60);

      const postIsoTree = await client.call("get_tree_state", {}, 15_000);
      assert.equal(ownValue(readOverride(postIsoTree, 61104) ?? {}, "name"), "Natural Energies");

      // 2. compare_slots_kernel replaces Heroic Tragedy 5998 with a plain Ruby via lua_cow and restores cleanly
      const cmp = await client.call(
        "eval_compare_slots",
        {
          entries: [
            {
              slot: "Jewel 60735",
              replacements: [{ slotName: "Jewel 60735", itemText: PLAIN_RUBY_RAW }],
            },
          ],
        },
        30_000,
      );
      const results = ownValue(cmp, "results");
      assert.ok(Array.isArray(results) && results.length === 1 && isRecord(results[0]));
      assert.equal(ownValue(results[0], "evalMode"), "lua_cow");
      assert.equal(ownValue(results[0], "valid"), true);
      assert.ok(
        Number(ownValue(results[0], "deltaEhp") ?? 0) < 0,
        `removing Natural Energies (+40% ES / +10% Light Res) must yield negative deltaEhp, got ${String(ownValue(results[0], "deltaEhp"))}`,
      );

      // Baseline must remain intact after compare_slots_kernel CoW restore
      const finalStats = await client.call("get_stats", {}, 15_000);
      const finalTree = await client.call("get_tree_state", {}, 15_000);
      assert.equal(readNum(finalStats, "EnergyShield"), baseEs);
      assert.equal(readNum(finalStats, "LightningResist"), baseLightRes);
      assert.equal(ownValue(readOverride(finalTree, 61104) ?? {}, "name"), "Natural Energies");
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("preserves Historic limitDisabled, conquered nodes, and mainOutput across repeated unallocated Timeless socket eval_isolated_node calls and injected errors", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-iso-limit-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "timeless_iso_limit",
    });
    await client.start();
    try {
      // Active Historic #1 (Undying Hate 8205) in allocated socket 61834 + 2nd Historic (Heroic Tragedy 5998) in unallocated socket 60735
      await client.call(
        "import_code",
        { code: xmlToShareCode(makeMonkDualHistoricXml(MONK_61834_BASE)), mode: "replace" },
        30_000,
      );
      const baseStats = await client.call("get_stats", {}, 15_000);
      const baseTribute = readNum(baseStats, "Tribute");
      const baseDps = readNum(baseStats, "CombinedDPS");
      const baseEhp = readNum(baseStats, "TotalEHP");
      assert.equal(baseTribute, 28);

      // Repeatedly evaluate adding unallocated 2nd Historic socket 60735 (which triggers PoB2 Historic limitDisabled inside calcs.buildOutput)
      for (let run = 0; run < 2; run += 1) {
        const evalRes = await client.call("eval_isolated_node", { id: 60735 }, 15_000);
        assert.equal(ownValue(evalRes, "op"), "add");
        const postStats = await client.call("get_stats", {}, 15_000);
        assert.equal(
          readNum(postStats, "Tribute"),
          baseTribute,
          `run ${run}: active Undying Hate Tribute must stay intact after evaluating 2nd Historic socket`,
        );
        assert.equal(readNum(postStats, "CombinedDPS"), baseDps);
        assert.equal(readNum(postStats, "TotalEHP"), baseEhp);
        const postTree = await client.call("get_tree_state", {}, 15_000);
        assert.equal(ownValue(readOverride(postTree, 63659) ?? {}, "name"), "Grand Tribute");
        assert.equal(ownValue(readOverride(postTree, 37688) ?? {}, "name"), "Ephemeral Contact");
      }

      // Subsequent independent isolated notable calc on 27417 must still work cleanly on intact baseline
      const indep = await client.call("eval_isolated_node", { id: 27417 }, 15_000);
      assert.equal(ownValue(indep, "name"), "Mystic Brew");
      assert.equal(readNum(await client.call("get_stats", {}, 15_000), "Tribute"), baseTribute);

      // Injected error inside calcs.buildOutput after flipping both jewels' limitDisabled=true must still restore cleanly
      const luaDir = locatePoe2Assets().luaDir.replaceAll("\\", "/");
      const errRes = runLuajitHarness(
        LIVE_ENGINE_DIR,
        runtimeDir,
        "timeless-iso-err",
        `
local buildCalls = 0
local rebuiltCount = 0
local item1 = { id = 3, baseName = "Timeless Jewel", jewelData = { conqueredBy = { id = 8205 }, limitDisabled = false } }
local item2 = { id = 4, baseName = "Timeless Jewel", jewelData = { conqueredBy = { id = 5998 }, limitDisabled = nil } }
local sockA = { id = 61834, type = "Socket", alloc = true, allocMode = 0, dn = "Jewel Socket" }
local sockB = { id = 60735, type = "Socket", alloc = false, allocMode = 0, dn = "Jewel Socket" }
local spec = {
  nodes = { [61834] = sockA, [60735] = sockB },
  allocNodes = { [61834] = sockA },
  jewels = { [61834] = 3, [60735] = 4 },
  BuildAllDependsAndPaths = function() rebuiltCount = rebuiltCount + 1 end,
}
local fakeBuild = {
  spec = spec,
  itemsTab = { items = { [3] = item1, [4] = item2 }, sockets = {} },
  calcsTab = {
    GetMiscCalculator = function()
      return function() return { CombinedDPS = 100, TotalEHP = 500 } end, { CombinedDPS = 100, TotalEHP = 500 }
    end,
  },
}
package.loaded["pob_host"] = { get_build = function() return fakeBuild end, frame = function() end }
package.loaded["tree_unlock_constraint"] = { is_node_unlocked = function() return true end, format_lock_reason = function() return "" end }
package.loaded["Modules.Calcs"] = {
  buildOutput = function()
    buildCalls = buildCalls + 1
    item1.jewelData.limitDisabled = true
    item2.jewelData.limitDisabled = true
    if buildCalls == 1 then error("injected_calcs_fault", 0) end
    return { player = { output = { CombinedDPS = 80, TotalEHP = 400 } } }
  end,
  getMiscCalculator = function()
    return function() return { CombinedDPS = 100, TotalEHP = 500 } end, { CombinedDPS = 100, TotalEHP = 500 }
  end,
}
local ISO = dofile(${JSON.stringify(`${luaDir}/node_power_isolated.lua`)})
local ok1, err1 = pcall(ISO.handle_eval_isolated_node, { id = 60735, action = "add" })
local afterErrLimit1 = item1.jewelData.limitDisabled
local afterErrLimit2 = item2.jewelData.limitDisabled
local afterErrAllocB = sockB.alloc
local ok2, res2 = pcall(ISO.handle_eval_isolated_node, { id = 60735, action = "add" })
io.stdout:write(dkjson.encode({
  ok1 = ok1,
  err1Matched = tostring(err1):find("injected_calcs_fault", 1, true) ~= nil,
  afterErrLimit1 = afterErrLimit1,
  afterErrLimit2IsNil = (afterErrLimit2 == nil),
  afterErrAllocB = afterErrAllocB,
  ok2 = ok2,
  afterOk2Limit1 = item1.jewelData.limitDisabled,
  afterOk2Limit2IsNil = (item2.jewelData.limitDisabled == nil),
  afterOk2AllocB = sockB.alloc,
  afterOk2Dps = ok2 and res2.after and res2.after.primaryDps or nil,
  rebuiltCount = rebuiltCount,
}), "\\n")
io.stdout:flush()
`,
      );
      assert.equal(ownValue(errRes, "ok1"), false);
      assert.equal(ownValue(errRes, "err1Matched"), true);
      assert.equal(ownValue(errRes, "afterErrLimit1"), false);
      assert.equal(ownValue(errRes, "afterErrLimit2IsNil"), true);
      assert.equal(ownValue(errRes, "afterErrAllocB"), false);
      assert.equal(ownValue(errRes, "ok2"), true);
      assert.equal(ownValue(errRes, "afterOk2Limit1"), false);
      assert.equal(ownValue(errRes, "afterOk2Limit2IsNil"), true);
      assert.equal(ownValue(errRes, "afterOk2AllocB"), false);
      assert.equal(ownValue(errRes, "afterOk2Dps"), 80);
      assert.ok(Number(ownValue(errRes, "rebuiltCount") ?? 0) >= 4);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
