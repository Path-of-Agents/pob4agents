// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray, ownValue, readOptionalNumber } from "@pob4agents/core";
import { isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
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

describe("@pob4agents/lua-bridge H.with_batch_gc and kernel full-GC removal", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("defines xpcall-guarded H.with_batch_gc in pob_host.lua and removes full collectgarbage('collect') from hot kernels", () => {
    const assets = locatePoe2Assets();
    const hostSrc = fs.readFileSync(path.join(assets.luaDir, "pob_host.lua"), "utf8");
    assert.match(hostSrc, /local BATCH_GC_EVERY = 24/);
    assert.match(hostSrc, /local BATCH_GC_MEM_KB = 48 \* 1024/);
    assert.match(hostSrc, /local BATCH_GC_STEP = 400/);
    assert.match(hostSrc, /function M\.with_batch_gc\(fn,\s*opts\)/);
    assert.match(hostSrc, /xpcall\(/);
    assert.match(hostSrc, /collectgarbage\("stop"\)/);
    assert.match(hostSrc, /collectgarbage\("step",\s*step\)/);
    assert.match(hostSrc, /collectgarbage\("restart"\)/);

    for (const file of ["support_rank_kernel.lua", "trade_kernel.lua", "unique_rank_kernel.lua"]) {
      const src = fs.readFileSync(path.join(assets.luaDir, file), "utf8");
      assert.doesNotMatch(
        src,
        /collectgarbage\s*\(\s*["']collect["']\s*\)/,
        `${file} must not invoke full collectgarbage("collect")`,
      );
      assert.match(
        src,
        /H\.with_batch_gc\(/,
        `${file} must wrap batch evaluation in H.with_batch_gc`,
      );
    }
  });

  it("stops GC on entry, steps every 24 iterations or >=48 MiB delta, and always restarts GC on normal return, nested scopes, and thrown errors", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-batch-gc-lua-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const body = `
local H = dofile(${JSON.stringify(`${luaDir}/pob_host.lua`)})

local orig_gc = _G.collectgarbage
local events = {}
local fake_kb = 1000
local step_finishes_cycle = false

local function reset_spy(start_kb, finishes)
  events = {}
  fake_kb = start_kb or 1000
  step_finishes_cycle = finishes == true
end

_G.collectgarbage = function(opt, arg)
  if opt == "count" then
    return fake_kb
  end
  events[#events + 1] = { opt = opt, arg = arg }
  if opt == "step" then
    return step_finishes_cycle
  end
  return 0
end

-- Case 1: 50 ticks -> stop on entry, step(400) at tick 24 & 48 + tail step, restart on exit, multi-return preserved.
reset_spy(1000, false)
local r1, r2, r3 = H.with_batch_gc(function(tick)
  for _ = 1, 50 do
    tick()
  end
  return "ok", nil, 42
end)
local case1_events = events

-- Case 2: >=48 MiB (49152 KB) allocation delta triggers step(400) immediately before 24 ticks,
-- and re-stops GC when step finishes a cycle.
reset_spy(2000, true)
local case2_val = H.with_batch_gc(function(tick)
  tick()
  fake_kb = fake_kb + 48 * 1024
  tick()
  return "mem-ok"
end)
local case2_events = events

-- Case 3: thrown error inside fn MUST still restore collectgarbage("restart") and propagate original error.
reset_spy(1000, false)
local ok_err, err_msg = pcall(function()
  H.with_batch_gc(function(tick)
    tick()
    tick()
    error("boom_batch_gc", 0)
  end)
end)
local case3_events = events

-- Case 4: nested H.with_batch_gc must only stop once on outer entry and restart once on outer exit.
reset_spy(1000, false)
local nested_res = H.with_batch_gc(function(outer_tick)
  outer_tick()
  local ok_inner, inner_err = pcall(function()
    H.with_batch_gc(function(inner_tick)
      inner_tick()
      error("inner_boom", 0)
    end)
  end)
  return (not ok_inner) and inner_err or "unexpected"
end)
local case4_events = events

-- Case 5: unpatched real LuaJIT collectgarbage normal + error paths.
_G.collectgarbage = orig_gc
local real_ok = H.with_batch_gc(function(tick)
  for i = 1, 30 do
    local _ = { i, tostring(i) }
    tick()
  end
  return true
end)
local real_err_ok, real_err_msg = pcall(function()
  H.with_batch_gc(function(tick)
    tick()
    error("real_gc_boom", 0)
  end)
end)

io.stdout:write(dkjson.encode({
  r1 = r1,
  r2IsNil = (r2 == nil),
  r3 = r3,
  case1Events = case1_events,
  case2Val = case2_val,
  case2Events = case2_events,
  case3Ok = ok_err,
  case3Err = err_msg,
  case3Events = case3_events,
  nestedRes = nested_res,
  case4Events = case4_events,
  realOk = real_ok,
  realErrOk = real_err_ok,
  realErrMsg = real_err_msg,
}), "\\n")
io.stdout:flush()
`;
      const out = runLuajitHarness(liveEngineDir, runtimeDir, "batch-gc", body);

      assert.equal(ownValue(out, "r1"), "ok");
      assert.equal(ownValue(out, "r2IsNil"), true);
      assert.equal(readOptionalNumber(out, "r3"), 42);

      const readOpts = (key: string): Array<{ opt: string; arg: number | undefined }> => {
        const raw = ownValue(out, key);
        assert.equal(isUnknownArray(raw), true, `${key} must be an array`);
        return (isUnknownArray(raw) ? raw : []).map((e) => {
          assert.equal(isRecord(e), true);
          const rec = isRecord(e) ? e : {};
          return {
            opt: typeof rec.opt === "string" ? rec.opt : "",
            arg: typeof rec.arg === "number" ? rec.arg : undefined,
          };
        });
      };

      // Case 1: stop, step(400) at 24, step(400) at 48, tail step(400) for remaining 2 ticks, restart.
      assert.deepEqual(readOpts("case1Events"), [
        { opt: "stop", arg: undefined },
        { opt: "step", arg: 400 },
        { opt: "step", arg: 400 },
        { opt: "step", arg: 400 },
        { opt: "restart", arg: undefined },
      ]);

      // Case 2: stop, step(400) on >=48 MiB jump, re-stop because step finished cycle, restart.
      assert.equal(ownValue(out, "case2Val"), "mem-ok");
      assert.deepEqual(readOpts("case2Events"), [
        { opt: "stop", arg: undefined },
        { opt: "step", arg: 400 },
        { opt: "stop", arg: undefined },
        { opt: "restart", arg: undefined },
      ]);

      // Case 3: error restores GC via restart and preserves exact error string.
      assert.equal(ownValue(out, "case3Ok"), false);
      assert.equal(ownValue(out, "case3Err"), "boom_batch_gc");
      assert.deepEqual(readOpts("case3Events"), [
        { opt: "stop", arg: undefined },
        { opt: "restart", arg: undefined },
      ]);

      // Case 4: nested error does NOT restart early; outer scope restarts once on exit.
      assert.equal(ownValue(out, "nestedRes"), "inner_boom");
      const case4 = readOpts("case4Events");
      assert.equal(case4[0]?.opt, "stop");
      assert.equal(case4.filter((e) => e.opt === "stop").length, 1);
      assert.equal(case4.filter((e) => e.opt === "restart").length, 1);
      assert.equal(case4[case4.length - 1]?.opt, "restart");

      // Case 5: real unpatched LuaJIT collectgarbage works cleanly on normal & error paths.
      assert.equal(ownValue(out, "realOk"), true);
      assert.equal(ownValue(out, "realErrOk"), false);
      assert.equal(ownValue(out, "realErrMsg"), "real_gc_boom");
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
