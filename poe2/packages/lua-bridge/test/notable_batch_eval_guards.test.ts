// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { ownValue, readOptionalNumber } from "@pob4agents/core";
import { isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { EvalUnallocatedNotablesRequestSchema } from "@pob4agents/schema";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

function resolveLiveEngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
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

-- 4. fastEnv hygiene: initEnv wrapper clears talismanModList/theIronMass/weaponModList1 to nil and explodeSources to {},
--    and restores original calcs_mod.initEnv on normal and error exits.
local seen_talisman_nil = false
local seen_explode_empty = false
local orig_init_calls = 0
local fake_calcs = {
  initEnv = function(_b, _m, _ov, spec_env)
    orig_init_calls = orig_init_calls + 1
    if spec_env and spec_env.env then
      seen_talisman_nil = (spec_env.env.talismanModList == nil)
      seen_explode_empty = (type(spec_env.env.explodeSources) == "table" and #spec_env.env.explodeSources == 0)
    end
    return spec_env and spec_env.env or {}
  end,
}
local orig_init_ref = fake_calcs.initEnv
local dirty_env = { talismanModList = {}, theIronMass = {}, weaponModList1 = {}, explodeSources = { { id = 1 } }, itemWarnings = { a = 1 } }
NBE.with_isolated_batch_guards(spec_inherited, fake_calcs, function(tick)
  fake_calcs.initEnv(nil, "CALCULATOR", {}, { env = dirty_env })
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
  seenTalismanNil = seen_talisman_nil,
  seenExplodeEmpty = seen_explode_empty,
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

      assert.equal(ownValue(out, "seenTalismanNil"), true);
      assert.equal(ownValue(out, "seenExplodeEmpty"), true);
      assert.equal(readOptionalNumber(out, "origInitCalls"), 1);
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
});
