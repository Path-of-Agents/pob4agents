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

function buildNotableGuardsHarnessLua(luaDir: string): string {
  return `
local H = dofile(${JSON.stringify(`${luaDir}/pob_host.lua`)})
package.loaded.pob_host = H
package.loaded["Modules.Calcs"] = {}
package.loaded.tree_unlock_constraint = { is_node_unlocked = function() return true end }

local NBE = dofile(${JSON.stringify(`${luaDir}/notable_batch_eval.lua`)})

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

-- 3. make_node_cache_key deduplicates identical effects and excludes special nodes.
local rads = { { nodes = { [200] = true } } }
local k_a1 = NBE.make_node_cache_key({ id = 100, type = "Notable", modKey = "IncLife:10" }, rads)
local k_a2 = NBE.make_node_cache_key({ id = 101, type = "Notable", modKey = "IncLife:10" }, rads)
local k_rad = NBE.make_node_cache_key({ id = 200, type = "Notable", modKey = "IncLife:10" }, rads)
local k_arm = NBE.make_node_cache_key({ id = 102, type = "Notable", modKey = "IncLife:10", applyToArmour = true }, rads)
local k_necro = NBE.make_node_cache_key({ id = 39935, type = "Notable", modKey = "IncLife:10" }, rads)
local k_skill = NBE.make_node_cache_key({ id = 103, type = "Notable", modKey = "IncLife:10", grantedSkills = { { skillId = "X" } } }, rads)
local k_ks = NBE.make_node_cache_key({ id = 104, type = "Keystone", modKey = "KS", keystoneMod = { name = "X" } }, rads)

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
  radiusDiffers = (k_rad ~= nil and k_rad ~= k_a1),
  armourDiffers = (k_arm ~= nil and k_arm ~= k_a1),
  necroSkipped = (k_necro == nil),
  grantedSkillSkipped = (k_skill == nil),
  keystoneModSkipped = (k_ks == nil),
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
      assert.equal(ownValue(out, "radiusDiffers"), true);
      assert.equal(ownValue(out, "armourDiffers"), true);
      assert.equal(ownValue(out, "necroSkipped"), true);
      assert.equal(ownValue(out, "grantedSkillSkipped"), true);
      assert.equal(ownValue(out, "keystoneModSkipped"), true);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
