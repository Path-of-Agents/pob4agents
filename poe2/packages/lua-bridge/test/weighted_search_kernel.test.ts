// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, readOptionalNumber, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

const LIVE_RESIST_RING_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 25 to 50 Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Cinder Band
Ruby Ring
Implicits: 1
+25% to Fire Resistance
+75 to maximum Life
+35% to Fire Resistance
+35% to Cold Resistance
Adds 8 to 16 Physical Damage to Attacks
</Item>
    <Item id="3">Rarity: RARE
Storm Carapace
Smuggler Coat
Implicits: 0
+80 to maximum Life
+40% to Fire Resistance
+40% to Cold Resistance
+40% to Lightning Resistance
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Ring 1" itemId="2"/>
      <Slot name="Body Armour" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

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

  it("merges keeps into enabled and groups using stronger lower bounds, handles disabled groups, and warns on max conflicts", {
    skip: engineDir.length === 0,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wsk-merge-keeps-"));
    try {
      const mergeCheck = runLuajitHarness(
        engineDir,
        runtimeDir,
        "wsk-merge-keeps",
        `
local WSK = require("weighted_search_kernel")

-- Case A: existing weak lower bound min=10 (with max=60) + keep needing 30 -> min=30, max=60 & summary min=30
local stats_weak = {
  {
    type = "and",
    filters = {
      { id = "pseudo.pseudo_total_fire_resistance", value = { min = 10, max = 60 } },
      { id = "pseudo.pseudo_total_cold_resistance", value = { max = 20 } },
    },
  },
}
local eff_weak, warn_weak = WSK.merge_keeps_into_stats(stats_weak, {
  { id = "pseudo.pseudo_total_fire_resistance", min = 30, label = "Fire Resistance", reason = "resist_cap" },
  { id = "pseudo.pseudo_total_cold_resistance", min = 30, label = "Cold Resistance", reason = "resist_cap" },
})

-- Case B: existing 'and' group is disabled=true -> keeps must create a NEW enabled 'and' group
local stats_disabled = {
  {
    type = "and",
    disabled = true,
    filters = {
      { id = "pseudo.pseudo_total_fire_resistance", value = { min = 5 } },
    },
  },
}
local eff_disabled, warn_disabled = WSK.merge_keeps_into_stats(stats_disabled, {
  { id = "pseudo.pseudo_total_fire_resistance", min = 30, label = "Fire Resistance", reason = "resist_cap" },
})

io.stdout:write(dkjson.encode({
  stats_weak = stats_weak,
  eff_weak = eff_weak,
  warn_weak = warn_weak,
  stats_disabled = stats_disabled,
  eff_disabled = eff_disabled,
  warn_disabled = warn_disabled,
}), "\\n")
`,
      );
      const statsWeak = Array.isArray(mergeCheck.stats_weak)
        ? mergeCheck.stats_weak.filter(isRecord)
        : [];
      const weakFilters = Array.isArray(statsWeak[0]?.filters)
        ? statsWeak[0].filters.filter(isRecord)
        : [];
      assert.deepEqual(weakFilters, [
        { id: "pseudo.pseudo_total_fire_resistance", value: { min: 30, max: 60 } },
        { id: "pseudo.pseudo_total_cold_resistance", value: { max: 20 } },
      ]);
      const effWeak = Array.isArray(mergeCheck.eff_weak)
        ? mergeCheck.eff_weak.filter(isRecord)
        : [];
      assert.deepEqual(
        effWeak.map((k) => ({ id: k.id, min: k.min })),
        [{ id: "pseudo.pseudo_total_fire_resistance", min: 30 }],
      );
      const warnWeak = Array.isArray(mergeCheck.warn_weak) ? mergeCheck.warn_weak.map(String) : [];
      assert.ok(
        warnWeak.some((w) => w.includes("[keeps-conflict]") && w.includes("cold_resistance")),
      );

      const statsDisabled = Array.isArray(mergeCheck.stats_disabled)
        ? mergeCheck.stats_disabled.filter(isRecord)
        : [];
      assert.equal(statsDisabled.length, 2, "must create a new enabled and group");
      assert.equal(statsDisabled[0]?.disabled, true);
      assert.equal(statsDisabled[1]?.type, "and");
      assert.notEqual(statsDisabled[1]?.disabled, true);
      assert.deepEqual(statsDisabled[1]?.filters, [
        { id: "pseudo.pseudo_total_fire_resistance", value: { min: 30 } },
      ]);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("runs live PoB2 trade_generate_query end-to-end with stripped resist keeps, WSK.compute_min_weight, and white-base otherBases", {
    skip: engineDir.length === 0,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-trade-kernel-e2e-"));
    const client = new BridgeClient({ engineDir, runtimeDir, slotName: "wsk-e2e" });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
      await client.call(
        "import_code",
        { code: xmlToShareCode(LIVE_RESIST_RING_BUILD_XML), mode: "replace" },
        30_000,
      );
      const res = await client.call(
        "trade_generate_query",
        {
          slotName: "Ring 1",
          league: "Standard",
          weightedKernel: true,
        },
        60_000,
      );
      assert.equal(res.error ?? null, null);
      const queryJson = typeof res.queryJson === "string" ? res.queryJson : "";
      assert.ok(queryJson.length > 0, "expected non-empty queryJson");
      const parsedQuery: unknown = JSON.parse(queryJson);
      assert.ok(isRecord(parsedQuery) && isRecord(parsedQuery.query));
      const stats = Array.isArray(parsedQuery.query.stats)
        ? parsedQuery.query.stats.filter(isRecord)
        : [];
      const weightGroup = stats.find((g) => g.type === "weight");
      assert.ok(weightGroup !== undefined, "expected weight stat group");
      const weightFilters = Array.isArray(weightGroup.filters)
        ? weightGroup.filters.filter(isRecord)
        : [];
      assert.ok(weightFilters.length > 0, "expected weighted stat filters");

      const plan = isRecord(res.weightedPlan) ? res.weightedPlan : null;
      assert.ok(plan !== null, "expected weightedPlan metadata");
      const minWeight = readOptionalNumber(res, "minWeight") ?? 0;
      const planMinWeight = readOptionalNumber(plan, "minWeight") ?? 0;
      assert.ok(
        minWeight > 0,
        `expected positive minWeight from WSK.compute_min_weight, got ${minWeight}`,
      );
      assert.equal(planMinWeight, minWeight);
      const wgVal = isRecord(weightGroup.value) ? weightGroup.value : {};
      assert.equal(readOptionalNumber(wgVal, "min"), minWeight);

      // Stripping the Fire/Cold res ring creates resistance deficits -> keeps() + `and` group
      const keeps = Array.isArray(plan.keeps) ? plan.keeps.filter(isRecord) : [];
      assert.ok(
        keeps.some((k) => k.id === "pseudo.pseudo_total_fire_resistance"),
        "expected Fire Resistance keep from stripping load-bearing Ruby Ring",
      );
      const andGroup = stats.find((g) => g.type === "and");
      assert.ok(andGroup !== undefined, "expected mandatory and group for keeps");
      const andFilters = Array.isArray(andGroup.filters) ? andGroup.filters.filter(isRecord) : [];
      assert.ok(
        andFilters.some((f) => f.id === "pseudo.pseudo_total_fire_resistance"),
        "expected Fire Resistance keep attached to query and group",
      );

      // otherBases compares white-base vs white-base (finite scores; not full-affix vs white-base skew)
      const otherBases = Array.isArray(plan.otherBases) ? plan.otherBases.filter(isRecord) : [];
      assert.ok(otherBases.length > 0, "expected alternative ring bases");
      for (const b of otherBases) {
        const delta = readOptionalNumber(b, "scoreDelta");
        assert.ok(delta !== undefined && Number.isFinite(delta), "scoreDelta must be finite");
      }
      const topDelta = readOptionalNumber(otherBases[0] ?? {}, "scoreDelta") ?? -999;
      assert.ok(
        topDelta > -0.5,
        `expected apples-to-apples white-base delta (not full-affix skew), got ${topDelta}`,
      );
    } finally {
      await client.close().catch(() => {});
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("computes non-locked resistance recovery deficits for uncapped builds without polluting zero-contribution slots or Chaos resist", {
    skip: engineDir.length === 0,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wsk-deficits-"));
    try {
      const parsed = runLuajitHarness(
        engineDir,
        runtimeDir,
        "wsk-deficits",
        `
local WSK = require("weighted_search_kernel")

-- 1. Capped build (75/75), stripping +35 Fire Ring -> 40 -> needs 35
local d_capped = WSK.collect_stripped_deficits(
  { FireResist = 75, FireResistMax = 75, ColdResist = 75, ColdResistMax = 75, LightningResist = 75, LightningResistMax = 75, ChaosResist = 20, ChaosResistMax = 75 },
  { FireResist = 40, ColdResist = 75, LightningResist = 75, ChaosResist = 0 }
)

-- 2. Moderate deficit build (55/75), stripping +20 Fire Ring -> 35 -> must recover toward 75 cap (needs 40, NOT locked at 20!)
local d_deficit = WSK.collect_stripped_deficits(
  { FireResist = 55, FireResistMax = 75, ColdResist = 50, ColdResistMax = 75, LightningResist = 75, LightningResistMax = 75 },
  { FireResist = 35, ColdResist = 50, LightningResist = 75 }
)

-- 3. Severe deficit build (10/75), stripping +20 Fire Ring -> -10 (gap=85) -> clamped to single-slot cap 45 (recovers +25 without demanding impossible +85)
local d_severe = WSK.collect_stripped_deficits(
  { FireResist = 10, FireResistMax = 75 },
  { FireResist = -10 }
)

-- 4. Capped build with massive +60 Ruby Ring (75/75 -> 15) -> preserves full 60 (never below slot preservation)
local d_big_ruby = WSK.collect_stripped_deficits(
  { FireResist = 75, FireResistMax = 75 },
  { FireResist = 15 }
)

-- 5. Already slightly short on Spirit (-5) and stripping +30 Spirit amulet (-35) -> recovers full 35 Spirit;
--    stripping non-Spirit ring (-5 -> -5) does NOT demand Spirit on the ring!
local d_spirit_amulet = WSK.collect_stripped_deficits({ SpiritUnreserved = -5 }, { SpiritUnreserved = -35 })
local d_spirit_ring = WSK.collect_stripped_deficits({ SpiritUnreserved = -5 }, { SpiritUnreserved = -5 })

io.stdout:write(dkjson.encode({
  capped = d_capped,
  deficit = d_deficit,
  severe = d_severe,
  big_ruby = d_big_ruby,
  spirit_amulet = d_spirit_amulet,
  spirit_ring = d_spirit_ring,
}), "\\n")
`,
      );

      const pick = (raw: unknown): Array<{ statId: unknown; deficit: unknown }> =>
        Array.isArray(raw)
          ? raw.filter(isRecord).map((d) => ({ statId: d.statId, deficit: d.deficit }))
          : [];

      assert.deepEqual(pick(parsed.capped), [
        { statId: "pseudo.pseudo_total_fire_resistance", deficit: 35 },
      ]);
      // Deficit build: Fire recovers 40 (to reach 75 cap), Cold untouched (slot contributed 0)
      assert.deepEqual(pick(parsed.deficit), [
        { statId: "pseudo.pseudo_total_fire_resistance", deficit: 40 },
      ]);
      assert.deepEqual(pick(parsed.severe), [
        { statId: "pseudo.pseudo_total_fire_resistance", deficit: 45 },
      ]);
      assert.deepEqual(pick(parsed.big_ruby), [
        { statId: "pseudo.pseudo_total_fire_resistance", deficit: 60 },
      ]);
      assert.deepEqual(pick(parsed.spirit_amulet), [
        { statId: "explicit.stat_3981240776", deficit: 35 },
      ]);
      assert.deepEqual(pick(parsed.spirit_ring), []);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("recovers toward Fire Resistance cap instead of locking at uncapped current resist in live trade_generate_query", {
    skip: engineDir.length === 0,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-trade-deficit-live-"));
    const client = new BridgeClient({ engineDir, runtimeDir, slotName: "wsk-deficit-live" });
    const deficitXml = LIVE_RESIST_RING_BUILD_XML.replace(
      "+35% to Fire Resistance",
      "+15% to Fire Resistance",
    ).replace("+25% to Fire Resistance", "+10% to Fire Resistance");
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
      await client.call(
        "import_code",
        { code: xmlToShareCode(deficitXml), mode: "replace" },
        30_000,
      );
      const stats = await client.call("get_stats", {}, 15_000);
      const curFire = readOptionalNumber(stats, "FireResist") ?? 0;
      assert.ok(curFire < 75, `expected uncapped FireResist < 75, got ${curFire}`);
      const res = await client.call(
        "trade_generate_query",
        { slotName: "Ring 1", league: "Standard", weightedKernel: true },
        60_000,
      );
      assert.equal(res.error ?? null, null);
      const plan = isRecord(res.weightedPlan) ? res.weightedPlan : {};
      const keeps = Array.isArray(plan.keeps) ? plan.keeps.filter(isRecord) : [];
      const fireKeep = keeps.find((k) => k.id === "pseudo.pseudo_total_fire_resistance");
      assert.ok(fireKeep !== undefined, "expected Fire Resistance keep on deficit build");
      const fireMin = readOptionalNumber(fireKeep, "min") ?? 0;
      // Ring contributes 25% Fire Res; old buggy min(cur, cap)-stripped locked keep at 25%.
      // Fixed recovery asks for > 25% (up to single-slot cap 45%) to help recover toward 75% cap!
      assert.ok(
        fireMin > 25 && fireMin <= 45,
        `expected deficit Fire Resistance keep in (25, 45], got ${fireMin}`,
      );
    } finally {
      await client.close().catch(() => {});
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("preserves stripped resist, attribute, and Spirit floors in trade_kernel.lua inline fallback when WSK.collect_stripped_deficits is absent", {
    skip: engineDir.length === 0,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-trade-fallback-"));
    try {
      const parsed = runLuajitHarness(
        engineDir,
        runtimeDir,
        "trade-kernel-fallback",
        `
local real_wsk = require("weighted_search_kernel")
local partial_wsk = {}
for k, v in pairs(real_wsk) do
  if k ~= "collect_stripped_deficits" then partial_wsk[k] = v end
end
package.loaded["weighted_search_kernel"] = partial_wsk

local fake_tqg = {
  tradeTypeIndex = 1,
  WeightedRatioOutputs = function(_base, out) return (out and out.CombinedDPS) or 1000 end,
  StartQuery = function(self)
    self.requesterCallback(self.requesterContext, {
      query = {
        status = { option = "securable" },
        stats = {
          { type = "weight", value = { min = 1 }, filters = { { id = "explicit.stat_life", value = { weight = 10 } } } },
        },
      },
    }, nil)
  end,
  statLabels = { ["explicit.stat_life"] = "+# to maximum Life" },
}
local base_out = { FireResist = 60, FireResistMax = 75, Str = 120, ReqStr = 110, SpiritUnreserved = 10, CombinedDPS = 1000 }
local stripped_out = { FireResist = 35, FireResistMax = 75, Str = 95, ReqStr = 110, SpiritUnreserved = -25, CombinedDPS = 800 }
_G.data = {
  powerStatList = { { stat = "CombinedDPS", label = "Combined DPS" } },
}
local fake_build = {
  data = {
    powerStatList = { { stat = "CombinedDPS", label = "Combined DPS" } },
    itemBases = {},
  },
  itemsTab = {
    slots = { ["Ring 1"] = { selItemId = 1 } },
    items = { [1] = { name = "Test Ring", baseName = "Ruby Ring", explicitModLines = {} } },
  },
  calcsTab = {
    mainOutput = base_out,
    GetMiscCalculator = function()
      return function() return stripped_out end, base_out
    end,
  },
}
package.loaded["pob_host"] = {
  json_obj = function(t) return t or {} end,
  now_ms = function() return 1 end,
  get_build = function() return fake_build end,
}
package.loaded["Classes.TradeQueryGenerator"] = nil
local tk = require("trade_kernel")
tk._cached_tqg = fake_tqg
local res = tk.rpc_handlers.trade_generate_query({ slotName = "Ring 1", league = "Standard", weightedKernel = true })
io.stdout:write(dkjson.encode({ keeps = res.weightedPlan and res.weightedPlan.keeps or {} }), "\\n")
`,
      );
      const keeps = Array.isArray(parsed.keeps) ? parsed.keeps.filter(isRecord) : [];
      const byId = new Map(keeps.map((k) => [String(k.id), readOptionalNumber(k, "min")]));
      assert.equal(byId.get("pseudo.pseudo_total_fire_resistance"), 40);
      assert.equal(byId.get("pseudo.pseudo_total_strength"), 15);
      assert.equal(byId.get("explicit.stat_3981240776"), 25);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
