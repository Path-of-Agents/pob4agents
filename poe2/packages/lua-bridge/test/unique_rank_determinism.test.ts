// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalNumber,
  readOptionalString,
  xmlToShareCode,
} from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

const LIVE_POE2_RANGER_XML = `<?xml version="1.0" encoding="UTF-8"?>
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
Adds 20 to 40 Physical Damage
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function stripElapsedMs(payload: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (k !== "elapsedMs") {
      out[k] = v;
    }
  }
  return out;
}

function assertCleanResultRows(payload: Readonly<Record<string, unknown>>, label: string): void {
  const results = ownValue(payload, "results");
  assert.equal(isUnknownArray(results), true, `${label}: results must be an array`);
  const rows = isUnknownArray(results) ? results : [];
  assert.ok(rows.length > 0, `${label}: expected non-empty results`);
  for (const row of rows) {
    assert.equal(isRecord(row), true, `${label}: each row must be an object`);
    if (!isRecord(row)) {
      continue;
    }
    assert.equal(Object.hasOwn(row, "_item"), false, `${label}: leaked _item internal field`);
    assert.equal(Object.hasOwn(row, "_sortKey"), false, `${label}: leaked _sortKey internal field`);
    assert.ok((readOptionalString(row, "name") ?? "").length > 0, `${label}: row missing name`);
  }
}

describe("@pob4agents/lua-bridge unique_rank_kernel determinism", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("enforces deterministic pre-sorting before max_scan, full tie-breaker ordering, and internal key cleanup in source", () => {
    const assets = locatePoe2Assets();
    const luaPath = path.join(assets.luaDir, "unique_rank_kernel.lua");
    const src = fs.readFileSync(luaPath, "utf8");

    const runFnIdx = src.indexOf("local function run_rank_uniques_slot");
    assert.ok(runFnIdx >= 0, "unique_rank_kernel.lua must define run_rank_uniques_slot");
    const runSrc = src.slice(runFnIdx);

    const preSortIdx = runSrc.indexOf("table.sort(eligible");
    const evalLoopIdx = runSrc.indexOf("local out = eval_unique(");
    assert.ok(preSortIdx > 0, "unique_rank_kernel.lua must sort eligible uniques before scanning");
    assert.ok(
      evalLoopIdx > preSortIdx,
      "unique_rank_kernel.lua must evaluate candidates only after deterministic pre-sorting",
    );

    const candSortIdx = runSrc.indexOf("table.sort(candidates");
    assert.ok(candSortIdx > evalLoopIdx, "unique_rank_kernel.lua must sort candidates after eval");
    const candSortBlock = runSrc.slice(candSortIdx, candSortIdx + 400);
    assert.match(candSortBlock, /a\.deltaStat\s*~=\s*b\.deltaStat/);
    assert.match(candSortBlock, /a\.deltaEhp\s*~=\s*b\.deltaEhp/);
    assert.match(candSortBlock, /a\.name\s*~=\s*b\.name/);
    assert.match(candSortBlock, /a\.baseName\s*~=\s*b\.baseName/);
    assert.match(candSortBlock, /a\._sortKey\s*<\s*b\._sortKey/);

    assert.match(runSrc, /row\._item\s*=\s*nil/);
    assert.match(runSrc, /row\._sortKey\s*=\s*nil/);
  });

  it("ranks same-title Grand Spectrum jewels and maxScan truncations deterministically across permuted Lua hash tables", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-unique-det-lua-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const body = `
local kernel_path = ${JSON.stringify(`${luaDir}/unique_rank_kernel.lua`)}
local function make_jewel(title, base_name, raw_body, bonus_dps)
  return {
    title = title,
    baseName = base_name,
    base = { name = base_name, type = "Jewel" },
    raw = "Rarity: UNIQUE\\n" .. title .. "\\n" .. base_name .. "\\n" .. raw_body,
    _bonus_dps = bonus_dps,
  }
end

local function run_case(order, max_scan, top_n, stat_name)
  local udb_list = {}
  for _, entry in ipairs(order) do
    udb_list[entry.k] = entry.v
  end
  _G.launch = {
    main = {
      uniqueDB = { loading = false, list = udb_list },
    },
  }
  local build = {
    itemsTab = {
      slots = { ["Jewel 1"] = {} },
      IsItemValidForSlot = function(_, item, slot_name)
        return slot_name == "Jewel 1" and item.base and item.base.type == "Jewel"
      end,
    },
    calcsTab = {
      GetMiscCalculator = function()
        local calc_fn = function(arg)
          local bonus = (arg.repItem and arg.repItem._bonus_dps) or 0
          return { CombinedDPS = 1000 + bonus, TotalEHP = 5000 }
        end
        return calc_fn, { CombinedDPS = 1000, TotalEHP = 5000 }
      end,
    },
  }
  package.loaded.pob_host = {
    now_ms = function() return 0 end,
    get_build = function() return build end,
    frame = function() end,
    with_batch_gc = function(fn) return fn(function() end) end,
  }
  local k = dofile(kernel_path)
  return k.rpc_handlers.rank_uniques_slot({
    slot = "Jewel 1",
    top = top_n,
    maxScan = max_scan,
    evalSanctified = false,
    stat = stat_name,
  })
end

-- Realistic PoE2 Grand Spectrum trio (same title, distinct Ruby/Emerald/Sapphire bases)
-- plus duplicate-base tie-break and extra jewels to test maxScan truncation under hash permutation.
local items_a = {
  { k = "z_sapphire", v = make_jewel("Grand Spectrum", "Sapphire", "2% increased Spirit per Grand Spectrum", 250) },
  { k = "m_emerald", v = make_jewel("Grand Spectrum", "Emerald", "6% increased Movement Speed per Grand Spectrum", 250) },
  { k = "a_ruby", v = make_jewel("Grand Spectrum", "Ruby", "6% increased Maximum Life per Grand Spectrum", 250) },
  { k = "k_prism", v = make_jewel("Prism of Belief", "Diamond", "+3 to Level of all Lightning Arrow Skills", 100) },
  { k = "b_darkness", v = make_jewel("Against the Darkness", "Time-Lost Diamond", "Small Passive Skills grant +4% Cold Resistance", 100) },
  { k = "c_meta", v = make_jewel("Controlled Metamorphosis", "Diamond", "Allocates passives in ring", 100) },
}
local items_b = {
  items_a[6], items_a[3], items_a[5], items_a[1], items_a[4], items_a[2],
}

local tied_a = run_case(items_a, 20, 6)
local tied_b = run_case(items_b, 20, 6)

-- Also verify maxScan = 3 selects the exact same lexicographically-first 3 entries regardless of hash order.
local trunc_a = run_case(items_a, 3, 3)
local trunc_b = run_case(items_b, 3, 3)

-- Also verify same title + same baseName ties are broken deterministically via _sortKey (raw + udb_key).
-- Ranking by TotalEHP ties deltaStat=0 and deltaEhp=0 while distinct CombinedDPS makes order observable.
local dup_a = {
  { k = "dup_2", v = make_jewel("Grand Spectrum", "Ruby", "Variant B", 500) },
  { k = "dup_1", v = make_jewel("Grand Spectrum", "Ruby", "Variant A", 200) },
}
local dup_b = { dup_a[2], dup_a[1] }
local dup_res_a = run_case(dup_a, 10, 2, "TotalEHP")
local dup_res_b = run_case(dup_b, 10, 2, "TotalEHP")

io.stdout:write(dkjson.encode({
  tiedA = tied_a,
  tiedB = tied_b,
  truncA = trunc_a,
  truncB = trunc_b,
  dupA = dup_res_a,
  dupB = dup_res_b,
}), "\\n")
io.stdout:flush()
`;
      const out = runLuajitHarness(liveEngineDir, runtimeDir, "unique-rank-det", body);
      const tiedA = ownValue(out, "tiedA");
      const tiedB = ownValue(out, "tiedB");
      const truncA = ownValue(out, "truncA");
      const truncB = ownValue(out, "truncB");
      const dupA = ownValue(out, "dupA");
      const dupB = ownValue(out, "dupB");

      assert.equal(isRecord(tiedA) && isRecord(tiedB), true);
      assert.equal(isRecord(truncA) && isRecord(truncB), true);
      assert.equal(isRecord(dupA) && isRecord(dupB), true);
      if (
        !isRecord(tiedA) ||
        !isRecord(tiedB) ||
        !isRecord(truncA) ||
        !isRecord(truncB) ||
        !isRecord(dupA) ||
        !isRecord(dupB)
      ) {
        return;
      }

      assertCleanResultRows(tiedA, "tiedA");
      assertCleanResultRows(tiedB, "tiedB");
      assert.deepEqual(stripElapsedMs(tiedA), stripElapsedMs(tiedB));

      // Verify exact alphabetical baseName tie-breaker order for Grand Spectrum: Emerald -> Ruby -> Sapphire.
      const tiedRows = isUnknownArray(ownValue(tiedA, "results")) ? ownValue(tiedA, "results") : [];
      assert.equal(isUnknownArray(tiedRows), true);
      const topThreeBases = (isUnknownArray(tiedRows) ? tiedRows : [])
        .slice(0, 3)
        .map((r) => (isRecord(r) ? readOptionalString(r, "baseName") : undefined));
      assert.deepEqual(topThreeBases, ["Emerald", "Ruby", "Sapphire"]);

      // Verify maxScan truncation selects the exact same deterministic subset across permuted tables.
      assertCleanResultRows(truncA, "truncA");
      assertCleanResultRows(truncB, "truncB");
      assert.equal(readOptionalNumber(truncA, "scannedCount"), 3);
      assert.deepEqual(stripElapsedMs(truncA), stripElapsedMs(truncB));
      const truncRows = isUnknownArray(ownValue(truncA, "results"))
        ? ownValue(truncA, "results")
        : [];
      const truncNames = (isUnknownArray(truncRows) ? truncRows : []).map((r) =>
        isRecord(r)
          ? `${readOptionalString(r, "name") ?? ""}:${readOptionalString(r, "baseName") ?? ""}`
          : "",
      );
      // Pre-sort order picks: Against the Darkness, Controlled Metamorphosis, Grand Spectrum (Emerald)
      // Ranked by deltaStat desc: Grand Spectrum (Emerald, +250) first, then Against the Darkness, Controlled Metamorphosis (+100).
      assert.deepEqual(truncNames, [
        "Grand Spectrum:Emerald",
        "Against the Darkness:Time-Lost Diamond",
        "Controlled Metamorphosis:Diamond",
      ]);

      assertCleanResultRows(dupA, "dupA");
      assertCleanResultRows(dupB, "dupB");
      assert.deepEqual(stripElapsedMs(dupA), stripElapsedMs(dupB));
      const dupRows = isUnknownArray(ownValue(dupA, "results")) ? ownValue(dupA, "results") : [];
      const dupDpsOrder = (isUnknownArray(dupRows) ? dupRows : []).map((r) =>
        isRecord(r) ? readOptionalNumber(r, "dps") : undefined,
      );
      assert.deepEqual(dupDpsOrder, [1200, 1500]);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("returns byte-identical Helmet rank_uniques_slot results across consecutive real PoB2 engine calls (full and maxScan=10)", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-unique-det-live-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "unique-rank-det-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      await client.call(
        "import_code",
        { code: xmlToShareCode(LIVE_POE2_RANGER_XML), mode: "replace" },
        30_000,
      );

      const fullRun1 = await client.call(
        "rank_uniques_slot",
        { slot: "Helmet", top: 10, evalSanctified: false, maxScan: 300 },
        30_000,
      );
      const fullRun2 = await client.call(
        "rank_uniques_slot",
        { slot: "Helmet", top: 10, evalSanctified: false, maxScan: 300 },
        30_000,
      );
      assertCleanResultRows(fullRun1, "Helmet full run 1");
      assertCleanResultRows(fullRun2, "Helmet full run 2");
      assert.deepEqual(stripElapsedMs(fullRun1), stripElapsedMs(fullRun2));

      const truncRun1 = await client.call(
        "rank_uniques_slot",
        { slot: "Helmet", top: 5, evalSanctified: false, maxScan: 10 },
        30_000,
      );
      const truncRun2 = await client.call(
        "rank_uniques_slot",
        { slot: "Helmet", top: 5, evalSanctified: false, maxScan: 10 },
        30_000,
      );
      assertCleanResultRows(truncRun1, "Helmet maxScan=10 run 1");
      assertCleanResultRows(truncRun2, "Helmet maxScan=10 run 2");
      assert.equal(readOptionalNumber(truncRun1, "scannedCount"), 10);
      assert.deepEqual(stripElapsedMs(truncRun1), stripElapsedMs(truncRun2));
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("matches unique mod-body lines and PobToolsTranslateDisplay ZH names/mods in unique_rank_kernel search", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-unique-search-lua-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const body = `
local kernel_path = ${JSON.stringify(`${luaDir}/unique_rank_kernel.lua`)}
_G.PobToolsTranslateDisplay = function(s)
  local map = {
    ["Screamcatcher"] = "捕啸者",
    ["Roaring Staff"] = "咆哮长杖",
    ["Enemies Pinned by you are Pacified"] = "被你钉身的敌人会陷入安抚状态",
  }
  return map[s] or s
end
local screamcatcher = {
  title = "Screamcatcher",
  baseName = "Roaring Staff",
  base = { name = "Roaring Staff", type = "Staff" },
  raw = "Rarity: UNIQUE\\nScreamcatcher\\nRoaring Staff\\nImplicits: 2\\nGrants Skill: Level (1-20) Eternal Screams\\nEnemies Pinned by you are Pacified",
  implicitModLines = { { line = "Grants Skill: Level (1-20) Eternal Screams" } },
  explicitModLines = { { line = "Enemies Pinned by you are Pacified" } },
}
local decoy = {
  title = "Plain Staff",
  baseName = "Quarterstaff",
  base = { name = "Quarterstaff", type = "Staff" },
  raw = "Rarity: UNIQUE\\nPlain Staff\\nQuarterstaff\\n+10 to Strength",
  explicitModLines = { { line = "+10 to Strength" } },
}
local build = {
  itemsTab = {
    slots = { ["Weapon 1"] = {} },
    IsItemValidForSlot = function() return true end,
  },
  calcsTab = {
    GetMiscCalculator = function()
      return function(arg)
        return { CombinedDPS = arg.repItem == screamcatcher and 2500 or 1100, TotalEHP = 5000 }
      end, { CombinedDPS = 1000, TotalEHP = 5000 }
    end,
  },
}
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  get_build = function() return build end,
  frame = function() end,
  with_batch_gc = function(fn) return fn(function() end) end,
}
_G.launch = { main = { uniqueDB = { loading = false, list = { screamcatcher, decoy } } } }
local kernel = dofile(kernel_path)
local out = {}
for _, q in ipairs({ "Enemies Pinned by you are Pacified", "eternal screams", "捕啸者", "被你钉身", "no_such_unique_xyz" }) do
  local res = kernel.rpc_handlers.rank_uniques_slot({ slot = "Weapon 1", search = q, evalSanctified = false })
  local names = {}
  for _, row in ipairs(res.results or {}) do names[#names + 1] = row.name end
  out[q] = names
end
io.stdout:write(dkjson.encode(out), "\\n")
io.stdout:flush()
`;
      const result = runLuajitHarness(liveEngineDir, runtimeDir, "unique-rank-search", body);
      assert.deepEqual(ownValue(result, "Enemies Pinned by you are Pacified"), ["Screamcatcher"]);
      assert.deepEqual(ownValue(result, "eternal screams"), ["Screamcatcher"]);
      assert.deepEqual(ownValue(result, "捕啸者"), ["Screamcatcher"]);
      assert.deepEqual(ownValue(result, "被你钉身"), ["Screamcatcher"]);
      assert.deepEqual(ownValue(result, "no_such_unique_xyz"), []);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
