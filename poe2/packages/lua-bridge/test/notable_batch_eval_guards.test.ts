// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  APP_DIR_NAME,
  isRecord,
  ownValue,
  readOptionalNumber,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  BridgeClient,
  callEvalUnallocatedNotables,
  isValidEngineDir,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";
import { EvalUnallocatedNotablesRequestSchema } from "@pob4agents/schema";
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

function buildCoreGuardCasesLua(): string {
  return `
-- 1. Metatable-inherited BuildAllDependsAndPaths is shadowed to no-op during batch and restored on normal & error exits.
local proto_badap_calls = 0
local SpecProto = {
  BuildAllDependsAndPaths = function()
    proto_badap_calls = proto_badap_calls + 1
  end,
}
local spec_inherited = setmetatable({}, { __index = SpecProto })

local con_calls = 0
local orig_con = _G.ConPrintf
_G.ConPrintf = function()
  con_calls = con_calls + 1
end

local gc_events = {}
local orig_gc = _G.collectgarbage
_G.collectgarbage = function(opt, arg)
  if opt == "count" then return 1000 end
  gc_events[#gc_events + 1] = opt
  return false
end

local ok_norm = NBE.with_isolated_batch_guards(spec_inherited, function(tick)
  spec_inherited:BuildAllDependsAndPaths()
  _G.ConPrintf("should_be_muted")
  tick()
  return "norm_ok"
end)
local badap_during_norm = proto_badap_calls
local con_during_norm = con_calls
local raw_after_norm = rawget(spec_inherited, "BuildAllDependsAndPaths")
spec_inherited:BuildAllDependsAndPaths()
_G.ConPrintf("after_norm")
local badap_after_norm = proto_badap_calls
local con_after_norm = con_calls

-- 2. Direct-property BuildAllDependsAndPaths + thrown error still restores both BuildAllDependsAndPaths, ConPrintf, and GC.
local direct_badap_calls = 0
local spec_direct = {
  BuildAllDependsAndPaths = function()
    direct_badap_calls = direct_badap_calls + 1
  end,
}
local ok_err, err_msg = pcall(function()
  NBE.with_isolated_batch_guards(spec_direct, function(tick)
    spec_direct:BuildAllDependsAndPaths()
    _G.ConPrintf("muted_before_err")
    tick()
    error("isolated_guard_boom", 0)
  end)
end)
local direct_during_err = direct_badap_calls
local con_during_err = con_calls
spec_direct:BuildAllDependsAndPaths()
_G.ConPrintf("after_err")
local direct_after_err = direct_badap_calls
local con_after_err = con_calls

_G.collectgarbage = orig_gc
_G.ConPrintf = orig_con
`;
}

function buildCacheAndHygieneCasesLua(): string {
  return `
-- 3. make_node_cache_key deduplicates identical effects, rejects empty modKey, and excludes special nodes.
local rads = { { nodes = { [200] = true } } }
local k_a1 = NBE.make_node_cache_key({ id = 100, type = "Notable", modKey = "IncLife:10" }, rads)
local k_a2 = NBE.make_node_cache_key({ id = 101, type = "Notable", modKey = "IncLife:10" }, rads)
local k_empty = NBE.make_node_cache_key({ id = 105, type = "Notable", modKey = "" }, rads)
local k_rad = NBE.make_node_cache_key({ id = 200, type = "Notable", modKey = "IncLife:10" }, rads)
local k_arm = NBE.make_node_cache_key({ id = 102, type = "Notable", modKey = "IncLife:10", applyToArmour = true }, rads)
local k_necro = NBE.make_node_cache_key({ id = 39935, type = "Notable", modKey = "IncLife:10" }, rads)
local k_skill = NBE.make_node_cache_key({ id = 103, type = "Notable", modKey = "IncLife:10", grantedSkills = { { skillId = "X" } } }, rads)
local k_ks = NBE.make_node_cache_key({ id = 104, type = "Keystone", modKey = "KS", keystoneMod = { name = "X" } }, rads)

-- 4. fastEnv hygiene: initEnv wrapper clears all 5 fields when accelerate does NOT skip item rebuild
--    (nil, { skipEHP = true }, { fullDPSOnly = true }, { nodeAlloc = true }), preserves all 5 fields when
--    accelerate skips item rebuild (everything / requirementsItems, e.g. calcFullDPS same-weapon-set skill
--    transitions), and restores original calcs_mod.initEnv on normal and error exits.
local function check_all_cleared(fe)
  return fe.talismanModList == nil
    and fe.theIronMass == nil
    and fe.weaponModList1 == nil
    and type(fe.explodeSources) == "table" and next(fe.explodeSources) == nil
    and type(fe.itemWarnings) == "table" and next(fe.itemWarnings) == nil
end
local function make_sentinels()
  return {
    talismanModList = { s = "tal" },
    theIronMass = { s = "iron" },
    weaponModList1 = { s = "wep1" },
    explodeSources = { { id = 1 } },
    itemWarnings = { a = 1 },
  }
end
local seen_cleared_nil_accel = false
local seen_cleared_skip_ehp = false
local seen_cleared_full_dps_only = false
local seen_cleared_node_alloc = false
local seen_preserved_everything = false
local seen_preserved_calc_fulldps = false
local seen_preserved_req_items = false
local current_case = ""
local current_sentinels = nil
local orig_init_calls = 0
local fake_calcs = {
  initEnv = function(_b, _m, _ov, spec_env)
    orig_init_calls = orig_init_calls + 1
    local fe = spec_env and spec_env.env or nil
    if fe ~= nil then
      if current_case == "nil_accel" then
        seen_cleared_nil_accel = check_all_cleared(fe)
      elseif current_case == "skip_ehp" then
        seen_cleared_skip_ehp = check_all_cleared(fe)
      elseif current_case == "full_dps_only" then
        seen_cleared_full_dps_only = check_all_cleared(fe)
      elseif current_case == "node_alloc" then
        seen_cleared_node_alloc = check_all_cleared(fe)
      elseif current_sentinels ~= nil then
        local same = fe.talismanModList == current_sentinels.talismanModList
          and fe.theIronMass == current_sentinels.theIronMass
          and fe.weaponModList1 == current_sentinels.weaponModList1
          and fe.explodeSources == current_sentinels.explodeSources
          and fe.itemWarnings == current_sentinels.itemWarnings
        if current_case == "everything" then
          seen_preserved_everything = same
        elseif current_case == "calc_fulldps" then
          seen_preserved_calc_fulldps = same
        elseif current_case == "req_items" then
          seen_preserved_req_items = same
        end
      end
    end
    return fe or {}
  end,
}
local orig_init_ref = fake_calcs.initEnv
NBE.with_isolated_batch_guards(spec_inherited, fake_calcs, function(tick)
  current_case = "nil_accel"
  fake_calcs.initEnv(nil, "CALCULATOR", {}, { env = make_sentinels() })

  current_case = "skip_ehp"
  fake_calcs.initEnv(nil, "CALCULATOR", {}, { env = make_sentinels(), accelerate = { skipEHP = true } })

  current_case = "full_dps_only"
  fake_calcs.initEnv(nil, "CALCULATOR", {}, { env = make_sentinels(), accelerate = { fullDPSOnly = true } })

  current_case = "node_alloc"
  fake_calcs.initEnv(nil, "CALCULATOR", {}, { env = make_sentinels(), accelerate = { nodeAlloc = true } })

  local preserve_cases = {
    { name = "everything", accel = { everything = true } },
    { name = "calc_fulldps", accel = { nodeAlloc = true, requirementsItems = true, requirementsGems = true, skills = true, everything = true } },
    { name = "req_items", accel = { requirementsItems = true } },
  }
  for _, pc in ipairs(preserve_cases) do
    local s = make_sentinels()
    local fe = {
      talismanModList = s.talismanModList,
      theIronMass = s.theIronMass,
      weaponModList1 = s.weaponModList1,
      explodeSources = s.explodeSources,
      itemWarnings = s.itemWarnings,
    }
    current_case = pc.name
    current_sentinels = s
    fake_calcs.initEnv(nil, "CALCULATOR", {}, { env = fe, accelerate = pc.accel })
  end
  current_sentinels = nil
  tick()
end)
local init_restored_after_norm = (fake_calcs.initEnv == orig_init_ref)
local ok_init_err = pcall(function()
  NBE.with_isolated_batch_guards(spec_inherited, fake_calcs, function()
    error("init_wrap_boom", 0)
  end)
end)
local init_restored_after_err = (fake_calcs.initEnv == orig_init_ref)

-- 5. clone_node_for_eval isolates node.grantedSkills so in-place wipeTable cannot mutate original spec node.
local orig_gs = { { skillId = "BonusSkill" } }
local src_node = { id = 500, type = "Notable", grantedSkills = orig_gs }
local cloned_node = NBE.clone_node_for_eval(src_node, 0)
for k in pairs(cloned_node.grantedSkills) do cloned_node.grantedSkills[k] = nil end
local orig_gs_preserved = (#src_node.grantedSkills == 1 and src_node.grantedSkills[1].skillId == "BonusSkill")

-- 6. P2-2 regression: rep_item ~= nil MUST disable out_cache so two same-modKey notables where one is
--    granted by replaceItemRaw ("Allocates NotableA") produce distinct deltas matching uncached calc.
local rep_calc_calls = 0
local fake_nodes = {
  [701] = { id = 701, dn = "NotableA", type = "Notable", modKey = "SharedIncDamage:20", recipe = { "Ire" } },
  [702] = { id = 702, dn = "NotableB", type = "Notable", modKey = "SharedIncDamage:20", recipe = { "Ire" } },
}
local fake_build = {
  spec = { nodes = fake_nodes, allocNodes = {} },
  itemsTab = { slots = { Amulet = {} } },
  calcsTab = {
    mainEnv = { grantedPassives = {}, radiusJewelList = {} },
    GetMiscCalculator = function()
      local calc_fn = function(ov)
        rep_calc_calls = rep_calc_calls + 1
        local added_id = nil
        if type(ov) == "table" and type(ov.addNodes) == "table" then
          for nd in pairs(ov.addNodes) do added_id = nd.id end
        end
        local rep_grants_701 = type(ov) == "table" and type(ov.repItem) == "table" and ov.repItem.raw:find("Allocates NotableA", 1, true) ~= nil
        local dps = 10000
        if rep_grants_701 then
          dps = (added_id == 702) and 12000 or 10000
        else
          dps = (added_id ~= nil) and 12000 or 10000
        end
        return { CombinedDPS = dps, TotalEHP = 5000 }
      end
      return calc_fn, { CombinedDPS = 10000, TotalEHP = 5000 }
    end,
  },
}
local orig_launch = _G.launch
local orig_make_obj = H.make_obj
_G.launch = { main = { modes = { BUILD = fake_build } } }
H.make_obj = function(_cls, raw) return { base = { type = "Amulet" }, raw = raw } end
local rep_res = NBE.handle_eval_unallocated_notables({
  nodeIds = { 701, 702 },
  includeKeystones = false,
  replaceSlotName = "Amulet",
  replaceItemRaw = "Rarity: RARE\\nTest\\nGold Amulet\\nImplicits: 1\\nAllocates NotableA",
})
_G.launch = orig_launch
H.make_obj = orig_make_obj
local rep_by_id = {}
for _, r in ipairs(rep_res.nodes) do rep_by_id[r.id] = r end
`;
}

function buildNotableGuardsHarnessLua(luaDir: string): string {
  return `
local H = dofile(${JSON.stringify(`${luaDir}/pob_host.lua`)})
package.loaded.pob_host = H
package.loaded["Modules.Calcs"] = {}
package.loaded.tree_unlock_constraint = { is_node_unlocked = function() return true end }

local NBE = dofile(${JSON.stringify(`${luaDir}/notable_batch_eval.lua`)})
${buildCoreGuardCasesLua()}
${buildCacheAndHygieneCasesLua()}
io.stdout:write(dkjson.encode({
  okNorm = ok_norm,
  badapDuringNorm = badap_during_norm,
  conDuringNorm = con_during_norm,
  rawAfterNormIsNil = (raw_after_norm == nil),
  badapAfterNorm = badap_after_norm,
  conAfterNorm = con_after_norm,
  okErr = ok_err,
  errMsg = err_msg,
  directDuringErr = direct_during_err,
  conDuringErr = con_during_err,
  directAfterErr = direct_after_err,
  conAfterErr = con_after_err,
  gcFirst = gc_events[1],
  gcLast = gc_events[#gc_events],
  sameEffectKeysEqual = (k_a1 ~= nil and k_a1 == k_a2),
  emptyModKeySkipped = (k_empty == nil),
  radiusDiffers = (k_rad ~= nil and k_rad ~= k_a1),
  armourDiffers = (k_arm ~= nil and k_arm ~= k_a1),
  necroSkipped = (k_necro == nil),
  grantedSkillSkipped = (k_skill == nil),
  keystoneModSkipped = (k_ks == nil),
  seenClearedNilAccel = seen_cleared_nil_accel,
  seenClearedSkipEhp = seen_cleared_skip_ehp,
  seenClearedFullDpsOnly = seen_cleared_full_dps_only,
  seenClearedNodeAlloc = seen_cleared_node_alloc,
  seenPreservedEverything = seen_preserved_everything,
  seenPreservedCalcFullDps = seen_preserved_calc_fulldps,
  seenPreservedReqItems = seen_preserved_req_items,
  origInitCalls = orig_init_calls,
  initRestoredAfterNorm = init_restored_after_norm,
  okInitErr = ok_init_err,
  initRestoredAfterErr = init_restored_after_err,
  origGsPreserved = orig_gs_preserved,
  repCalcCalls = rep_calc_calls,
  rep701Delta = rep_by_id[701] and rep_by_id[701].dpsDelta or -1,
  rep702Delta = rep_by_id[702] and rep_by_id[702].dpsDelta or -1,
}), "\\n")
io.stdout:flush()
`;
}

const DUAL_MINION_TALISMAN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="1" ascendClassId="0" nodes="54447,4739,22419,18407,47555,39886,56935,57710,8616,46819,61419,49512,15885,11679,61042,44344,39935"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1" includeInFullDPS="true">
        <Gem nameSpec="Skeletal Sniper" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1" includeInFullDPS="true">
        <Gem nameSpec="Skeletal Reaver" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Soul Sceptre
Rattling Sceptre
Quality: 20
Implicits: 0
+150 to Spirit
Allies in your Presence deal 30% increased Damage
</Item>
    <Item id="2">Rarity: RARE
Spirit Shroud
Silk Robe
Quality: 20
Implicits: 0
+200 to Spirit
+100 to maximum Life
</Item>
    <Item id="3">Rarity: RARE
Necro Talisman
Gold Amulet
Implicits: 0
Adds 40 to 80 Physical Damage to Attacks
80% increased Attack Speed
100% increased Critical Hit Chance
40% increased Critical Damage Bonus
60% increased Damage
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
      <Slot name="Amulet" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

const BARE_AMULET_RAW = ["Rarity: RARE", "Plain Talisman", "Gold Amulet", "Implicits: 0"].join(
  "\n",
);

describe("@pob4agents/lua-bridge notable_batch_eval fast-channel schema and Lua guards", () => {
  it("accepts skipEHP and skipTranslate booleans in EvalUnallocatedNotablesRequestSchema and rejects invalid values", () => {
    const okReq = EvalUnallocatedNotablesRequestSchema.safeParse({
      nodeIds: [101, 202],
      includeKeystones: false,
      useFullDPS: false,
      skipEHP: true,
      skipTranslate: true,
    });
    assert.equal(okReq.success, true);

    const badSkipType = EvalUnallocatedNotablesRequestSchema.safeParse({
      skipEHP: "yes",
    });
    assert.equal(badSkipType.success, false);

    const badUnknown = EvalUnallocatedNotablesRequestSchema.safeParse({
      skipEHP: true,
      unknownFlag: true,
    });
    assert.equal(badUnknown.success, false);
  });

  const liveEngineDir = resolveLiveEngineDir();
  it("guards BuildAllDependsAndPaths and ConPrintf with xpcall restoration and deduplicates exact powerCacheKey", {
    skip: liveEngineDir.length === 0 ? "PoB2 engine not installed in environment" : false,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-notable-guards-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const out = runLuajitHarness(
        liveEngineDir,
        runtimeDir,
        "notable-guards",
        buildNotableGuardsHarnessLua(luaDir),
      );

      assert.equal(ownValue(out, "okNorm"), "norm_ok");
      assert.equal(readOptionalNumber(out, "badapDuringNorm"), 0);
      assert.equal(readOptionalNumber(out, "conDuringNorm"), 0);
      assert.equal(ownValue(out, "rawAfterNormIsNil"), true);
      assert.equal(readOptionalNumber(out, "badapAfterNorm"), 1);
      assert.equal(readOptionalNumber(out, "conAfterNorm"), 1);

      assert.equal(ownValue(out, "okErr"), false);
      assert.equal(ownValue(out, "errMsg"), "isolated_guard_boom");
      assert.equal(readOptionalNumber(out, "directDuringErr"), 0);
      assert.equal(readOptionalNumber(out, "conDuringErr"), 1);
      assert.equal(readOptionalNumber(out, "directAfterErr"), 1);
      assert.equal(readOptionalNumber(out, "conAfterErr"), 2);

      assert.equal(ownValue(out, "gcFirst"), "stop");
      assert.equal(ownValue(out, "gcLast"), "restart");

      assert.equal(ownValue(out, "sameEffectKeysEqual"), true);
      assert.equal(ownValue(out, "emptyModKeySkipped"), true);
      assert.equal(ownValue(out, "radiusDiffers"), true);
      assert.equal(ownValue(out, "armourDiffers"), true);
      assert.equal(ownValue(out, "necroSkipped"), true);
      assert.equal(ownValue(out, "grantedSkillSkipped"), true);
      assert.equal(ownValue(out, "keystoneModSkipped"), true);

      assert.equal(ownValue(out, "seenClearedNilAccel"), true);
      assert.equal(ownValue(out, "seenClearedSkipEhp"), true);
      assert.equal(ownValue(out, "seenClearedFullDpsOnly"), true);
      assert.equal(ownValue(out, "seenClearedNodeAlloc"), true);
      assert.equal(ownValue(out, "seenPreservedEverything"), true);
      assert.equal(ownValue(out, "seenPreservedCalcFullDps"), true);
      assert.equal(ownValue(out, "seenPreservedReqItems"), true);
      assert.equal(readOptionalNumber(out, "origInitCalls"), 7);
      assert.equal(ownValue(out, "initRestoredAfterNorm"), true);
      assert.equal(ownValue(out, "okInitErr"), false);
      assert.equal(ownValue(out, "initRestoredAfterErr"), true);
      assert.equal(ownValue(out, "origGsPreserved"), true);

      // 1 replacement baseline + 2 distinct candidate evals (cache disabled when rep_item ~= nil).
      assert.equal(readOptionalNumber(out, "repCalcCalls"), 3);
      assert.equal(readOptionalNumber(out, "rep701Delta"), 0);
      assert.equal(readOptionalNumber(out, "rep702Delta"), 2000);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("preserves Necromantic Talisman (#39935) amulet mods across same-weapon-set dual-skill FullDPS evaluations", {
    skip: liveEngineDir.length === 0 ? "PoB2 engine not installed in environment" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-necro-talisman-fulldps-"));
    const client = new BridgeClient({
      slotName: "main",
      engineDir: liveEngineDir,
      runtimeDir,
      startupTimeoutMs: 45_000,
      defaultTimeoutMs: 90_000,
    });
    try {
      await client.start();
      await client.call("import_code", {
        code: xmlToShareCode(DUAL_MINION_TALISMAN_XML),
        mode: "replace",
      });

      const treeState = await client.call("get_tree_state", {});
      const allocated = Array.isArray(treeState.allocatedNodes) ? treeState.allocatedNodes : [];
      assert.equal(
        allocated.includes(39935),
        true,
        "Necromantic Talisman (#39935) must remain allocated after import",
      );

      const statsRes = await client.call("get_stats", {});
      const stats = isRecord(statsRes.stats) ? statsRes.stats : {};
      const fullDps = readOptionalNumber(stats, "FullDPS") ?? 0;
      const mainMinionDps =
        readOptionalNumber(stats, "MinionCombinedDPS") ??
        readOptionalNumber(stats, "MinionTotalDPS") ??
        0;
      assert.ok(fullDps > 0, `expected FullDPS > 0, got ${fullDps}`);
      assert.ok(
        mainMinionDps > 0 && fullDps > mainMinionDps * 1.1,
        `expected dual-skill FullDPS (${fullDps}) > single main minion DPS (${mainMinionDps})`,
      );

      // Probe real unallocated notables and confirm the amulet actively boosts FullDPS via #39935.
      const scan = await callEvalUnallocatedNotables(
        client,
        { includeKeystones: false, useFullDPS: true, skipEHP: true, skipTranslate: true },
        90_000,
      );
      assert.equal(scan.useFullDPS, true);
      assert.ok(
        scan.evaluatedCount > 40,
        `expected >40 unallocated notables, got ${scan.evaluatedCount}`,
      );

      const bareCheck = await callEvalUnallocatedNotables(
        client,
        {
          nodeIds: scan.nodes.slice(0, 1).map((n) => n.id),
          includeKeystones: false,
          useFullDPS: true,
          replaceSlotName: "Amulet",
          replaceItemRaw: BARE_AMULET_RAW,
        },
        60_000,
      );
      assert.ok(
        (bareCheck.replacedBaseDps ?? 0) < bareCheck.baseDps * 0.9,
        `expected Necromantic Talisman amulet mods to boost FullDPS materially (with=${bareCheck.baseDps}, bare=${String(bareCheck.replacedBaseDps)})`,
      );

      const nonZeroNodes = scan.nodes.filter((n) => Math.abs(n.dpsDelta) > 1);
      assert.ok(
        nonZeroNodes.length >= 3,
        `expected >=3 notables with non-zero FullDPS delta, got ${nonZeroNodes.length}`,
      );
      const targetIds = nonZeroNodes.slice(0, 8).map((n) => n.id);
      const targetSet = new Set(targetIds);
      const fillerIds = scan.nodes
        .map((n) => n.id)
        .filter((id) => !targetSet.has(id))
        .slice(0, 41 - targetIds.length);
      const batch41Ids = [...targetIds, ...fillerIds];
      assert.ok(batch41Ids.length >= 41);

      // Unwrapped baseline via eval_node_paths (direct GetMiscCalculator without initEnv wrapper).
      const unwrappedRes = await client.call(
        "eval_node_paths",
        {
          useFullDPS: true,
          candidates: targetIds.map((id) => ({
            key: `n_${id}`,
            mode: "add",
            nodeIds: [id],
          })),
        },
        90_000,
      );
      const unwrappedRows = Array.isArray(unwrappedRes.results) ? unwrappedRes.results : [];
      const unwrappedById = new Map<number, { readonly dps: number; readonly delta: number }>();
      for (const row of unwrappedRows) {
        if (!isRecord(row) || typeof row.key !== "string" || !row.key.startsWith("n_")) continue;
        const id = Number.parseInt(row.key.slice(2), 10);
        const outStats = isRecord(row.outputStats) ? row.outputStats : {};
        const deltas = isRecord(row.deltas) ? row.deltas : {};
        const dps = readOptionalNumber(outStats, "FullDPS");
        const delta = readOptionalNumber(deltas, "FullDPS");
        assert.ok(
          dps !== undefined && delta !== undefined,
          `unwrapped eval_node_paths missing FullDPS for node ${id}`,
        );
        unwrappedById.set(id, { dps, delta });
      }
      assert.equal(unwrappedById.size, targetIds.length);

      // Wrapped paths: (a) <=40 normal, (b) >40 fastEnv full pass, (c) >40 skipEHP (fullDPSOnly).
      const wrappedNormal = await callEvalUnallocatedNotables(
        client,
        { nodeIds: targetIds, includeKeystones: false, useFullDPS: true },
        90_000,
      );
      const wrappedFastFull = await callEvalUnallocatedNotables(
        client,
        { nodeIds: batch41Ids, includeKeystones: false, useFullDPS: true },
        90_000,
      );
      const wrappedFastSkipEhp = await callEvalUnallocatedNotables(
        client,
        { nodeIds: batch41Ids, includeKeystones: false, useFullDPS: true, skipEHP: true },
        90_000,
      );
      assert.equal(wrappedNormal.evaluatedCount, targetIds.length);
      assert.ok(wrappedFastFull.evaluatedCount > 40);
      assert.ok(wrappedFastSkipEhp.evaluatedCount > 40);

      for (const [label, batch] of [
        ["wrappedNormal", wrappedNormal],
        ["wrappedFastFull", wrappedFastFull],
        ["wrappedFastSkipEhp", wrappedFastSkipEhp],
      ] as const) {
        const byId = new Map(batch.nodes.map((n) => [n.id, n]));
        for (const id of targetIds) {
          const got = byId.get(id);
          const exp = unwrappedById.get(id);
          assert.ok(got !== undefined && exp !== undefined, `${label} missing node ${id}`);
          assert.ok(
            Math.abs(got.dps - exp.dps) <= 1e-6 * Math.max(1, Math.abs(exp.dps)),
            `${label} node ${id} FullDPS drift: got ${got.dps}, unwrapped ${exp.dps}`,
          );
          assert.ok(
            Math.abs(got.dpsDelta - exp.delta) <= 1e-6 * Math.max(1, Math.abs(exp.delta)),
            `${label} node ${id} FullDPS delta drift: got ${got.dpsDelta}, unwrapped ${exp.delta}`,
          );
        }
      }
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
