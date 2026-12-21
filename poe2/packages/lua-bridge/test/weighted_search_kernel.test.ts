// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord } from "@pob4agents/core";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      candidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    candidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    candidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

describe("weighted_search_kernel.lua pure algorithm unit suite", () => {
  const engineDir = resolveLiveEngineDir();

  it("executes goodRare tangent vs endgame secant branches, keeps(), and rank_other_bases() deterministically", {
    skip: engineDir.length === 0,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-weighted-kernel-"));
    try {
      const script = `
local K = require("weighted_search_kernel")

local candidates = {
  { statId = "explicit.stat_life", label = "+# to maximum Life", unitStep = 10, currentVal = 80, minVal = 40, maxVal = 100 },
  { statId = "explicit.stat_fire_res", label = "+#% to Fire Resistance", unitStep = 5, currentVal = 40, minVal = 20, maxVal = 45 },
  { statId = "explicit.stat_spell_dmg", label = "#% increased Spell Damage", unitStep = 5, currentVal = 30, minVal = 10, maxVal = 40 },
  { statId = "explicit.stat_noise", label = "Tiny noise stat", unitStep = 10, currentVal = 10, minVal = 5, maxVal = 15 },
}

-- Simulate a cap-saturated endgame build: Fire Res is capped at 75% when equipped (tangent slope = 0),
-- but stripping the ring drops Fire Res by 40% (huge secant chord value from stripped anchor!).
local function eval_fn(probe)
  if probe.anchor == "current" then
    if probe.statId == "explicit.stat_life" then return { score = 1000 + probe.delta * 2.0 } end
    if probe.statId == "explicit.stat_fire_res" then return { score = 1000 } end -- saturated cap!
    if probe.statId == "explicit.stat_spell_dmg" then return { score = 1000 + probe.delta * 4.0 } end
    if probe.statId == "explicit.stat_noise" then return { score = 1000 + probe.delta * 0.01 } end
  else
    -- Stripped anchor score = 800
    if probe.statId == "explicit.stat_life" then return { score = 800 + probe.delta * 2.0 } end
    if probe.statId == "explicit.stat_fire_res" then return { score = 800 + probe.delta * 5.0 } end
    if probe.statId == "explicit.stat_spell_dmg" then return { score = 800 + probe.delta * 4.0 } end
    if probe.statId == "explicit.stat_noise" then return { score = 800 + probe.delta * 0.01 } end
  end
  return { score = probe.anchor == "current" and 1000 or 800 }
end

local equipped_stats = {
  ["explicit.stat_life"] = 80,
  ["explicit.stat_fire_res"] = 40,
  ["explicit.stat_spell_dmg"] = 30,
  ["explicit.stat_str"] = 25,
}

-- 1. Mid-tier goodRare auto-selects tangent branch (rel_gain = 40/960 = 4.2% < 12%).
local tangent_plan = K.plan_weighted_search({
  slotName = "Ring 1",
  baselineScore = 1000,
  strippedScore = 960,
  candidates = candidates,
  evalFn = eval_fn,
  equippedStats = equipped_stats,
  constraints = {
    deficits = {
      { statId = "explicit.stat_fire_res", deficit = 28, reason = "resist_cap" },
      { statId = "explicit.stat_str", deficit = 40, reason = "attr_req" }, -- clamped to equipped 25
    },
    keepStats = { ["explicit.stat_spirit"] = 30 },
  },
  currentBase = { name = "Ruby Ring", score = 1000 },
  otherBases = {
    { name = "Ruby Ring", score = 1000 },
    { name = "Amethyst Ring", score = 1045, implicit = "+10% Chaos Resistance" },
    { name = "Topaz Ring", score = 990 },
    { name = "Prismatic Ring", score = 1080, implicit = "+10% All Ele Res" },
  },
  options = { topBases = 2 },
})

-- 2. Endgame item auto-selects secant branch (rel_gain = 200/800 = 25% >= 12%), rescuing saturated Fire Res!
local secant_plan = K.plan_weighted_search({
  slotName = "Ring 1",
  baselineScore = 1000,
  strippedScore = 800,
  candidates = candidates,
  evalFn = eval_fn,
  equippedStats = equipped_stats,
})

io.stdout:write(dkjson.encode({ tangent = tangent_plan, secant = secant_plan }), "\\n")
`;
      const parsed = runLuajitHarness(engineDir, runtimeDir, "weighted-kernel", script);
      const tangent = parsed.tangent;
      const secant = parsed.secant;
      assert.ok(isRecord(tangent) && isRecord(secant));

      assert.equal(tangent.branch, "good_rare_tangent");
      const tFilters = Array.isArray(tangent.filters) ? tangent.filters.filter(isRecord) : [];
      assert.deepEqual(
        tFilters.map((f) => f.id),
        ["explicit.stat_spell_dmg", "explicit.stat_life"],
        "tangent drops cap-saturated Fire Res and sub-threshold noise",
      );
      assert.equal(tFilters[0]?.weight, 100);
      assert.equal(tFilters[1]?.weight, 50);

      const keeps = Array.isArray(tangent.keeps) ? tangent.keeps.filter(isRecord) : [];
      assert.deepEqual(
        keeps.map((k) => ({ id: k.id, min: k.min })),
        [
          { id: "explicit.stat_fire_res", min: 28 },
          { id: "explicit.stat_spirit", min: 30 },
          { id: "explicit.stat_str", min: 25 },
        ],
      );

      const otherBases = Array.isArray(tangent.otherBases)
        ? tangent.otherBases.filter(isRecord)
        : [];
      assert.deepEqual(
        otherBases.map((b) => ({ name: b.name, scoreDelta: b.scoreDelta })),
        [
          { name: "Prismatic Ring", scoreDelta: 80 },
          { name: "Amethyst Ring", scoreDelta: 45 },
        ],
      );

      assert.equal(secant.branch, "endgame_secant");
      assert.equal(secant.branchReason, "high_item_contribution");
      const sFilters = Array.isArray(secant.filters) ? secant.filters.filter(isRecord) : [];
      assert.deepEqual(
        sFilters.map((f) => f.id),
        ["explicit.stat_fire_res", "explicit.stat_spell_dmg", "explicit.stat_life"],
        "endgame secant rescues saturated Fire Res as top weight",
      );
      assert.equal(sFilters[0]?.weight, 100);
      assert.equal(sFilters[1]?.weight, 80);
      assert.equal(sFilters[2]?.weight, 40);

      // 3. Zero-crossing ranges (-40..+40), all-negative ranges (-40..-10), and NaN/Inf options stay finite & positive.
      const edgeParsed = runLuajitHarness(
        engineDir,
        runtimeDir,
        "weighted-kernel-edges",
        `
local K = require("weighted_search_kernel")
local nan = 0 / 0
local inf = math.huge
local edge_cands = {
  { statId = "explicit.stat_zero_cross", label = "Zero-crossing (-40..40)", minVal = -40, maxVal = 40, unitStep = 5 },
  { statId = "explicit.stat_all_neg", label = "All-negative (-40..-10)", minVal = -40, maxVal = -10, unitStep = 4 },
}
local observed_deltas = {}
local filters = K.compute_secant_weights(edge_cands, 500, function(probe)
  observed_deltas[probe.statId] = probe.delta
  return { score = 500 + probe.delta * 3.0 }
end, { maxFilters = nan, minWeightRatio = -1 })
local bases = K.rank_other_bases(
  { name = "BaseA", score = 100 },
  { { name = "BaseB", score = 120 }, { name = "BaseC", score = 110 } },
  nil,
  { topBases = inf, minBaseScoreDelta = nan }
)
io.stdout:write(dkjson.encode({
  deltas = observed_deltas,
  filter_count = #filters,
  first_weight = filters[1] and filters[1].weight or nil,
  base_count = #bases,
}), "\\n")
`,
      );
      const deltas = isRecord(edgeParsed.deltas) ? edgeParsed.deltas : {};
      assert.equal(
        deltas["explicit.stat_zero_cross"],
        40,
        "zero midpoint must fall back to positive maxVal",
      );
      assert.equal(
        deltas["explicit.stat_all_neg"],
        4,
        "negative range must fall back to positive unitStep",
      );
      assert.equal(edgeParsed.filter_count, 2);
      assert.equal(edgeParsed.first_weight, 100);
      assert.equal(edgeParsed.base_count, 2);

      // 4. Verify trade_kernel.lua loads cleanly alongside weighted_search_kernel on live v0.27.0 engine.
      const kernelCheck = runLuajitHarness(
        engineDir,
        runtimeDir,
        "trade-kernel-load",
        `
local TK = require("trade_kernel")
local WSK = require("weighted_search_kernel")
io.stdout:write(dkjson.encode({
  has_generate = type(TK.rpc_handlers and TK.rpc_handlers.trade_generate_query) == "function",
  has_eval = type(TK.rpc_handlers and TK.rpc_handlers.trade_eval_items) == "function",
  has_plan = type(WSK.plan_weighted_search) == "function",
}), "\\n")
`,
      );
      assert.equal(kernelCheck.has_generate, true);
      assert.equal(kernelCheck.has_eval, true);
      assert.equal(kernelCheck.has_plan, true);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
