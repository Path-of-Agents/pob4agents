// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isValidEngineDir, locatePoe2Assets, runLuaHostCli } from "@pob4agents/lua-bridge";

function resolveLiveEngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function resolveGameDir(engineDir: string): string {
  const poe2Sub = path.join(engineDir, "PoE2");
  return fs.existsSync(path.join(poe2Sub, "HeadlessWrapper.lua")) ? poe2Sub : engineDir;
}

describe("unsimulated_skill_probe — generic defensive stat filtering, auto-retirement, WS, and additionalGrantedEffectId", () => {
  const liveEngineDir = resolveLiveEngineDir();

  it("filters timing/cooldown/speed stats, auto-retires once substantive stats map, scans additionalGrantedEffectId3, and respects active weapon set", {
    skip: liveEngineDir.length === 0,
    timeout: 30_000,
  }, () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-def-probe-lua-"));
    try {
      const assets = locatePoe2Assets();
      const runnerPath = path.join(tmpDir, "run_probe_checks.lua");
      const outPath = path.join(tmpDir, "out.json");
      const luaScript = [
        `local lua_dir = ${JSON.stringify(assets.luaDir)}`,
        'package.path = lua_dir .. "/?.lua;" .. package.path',
        'local USP = require("unsimulated_skill_probe")',
        `local out_path = ${JSON.stringify(outPath)}`,
        "data = { skillStatMap = {}, skills = {} }",
        "",
        "-- 1. Timing/cooldown/speed-only stats must produce 0 hits.",
        "local timing_only_ge = {",
        '  id = "TimingOnlyTest", name = "Timing Only", description = "Grants ward and recoup with duration.",',
        "  statSets = {{",
        "    stats = {",
        '      "support_mothers_ward_base_duration_ms",',
        '      "guard_on_stun_guard_duration_ms",',
        '      "support_hide_of_helbrym_guard_duration_ms",',
        '      "ward_remnants_spawn_remnant_on_immobilise_cooldown_ms",',
        '      "self_sacrifice_energy_shield_recovery_duration_ms",',
        '      "base_skill_buff_recoup_speed_%_to_apply",',
        '      "mana_remnants_spawn_remnant_on_crit_vs_elemental_ailment_enemy_every_X_ms",',
        "    },",
        "    levels = { [1] = { 6000, 4000, 4000, 3000, 2000, 50, 2000 } },",
        "    statMap = {},",
        "  }},",
        "}",
        "local timing_hits = USP.scan_unmapped_defensive_skill_stats({}, { player = { activeSkillList = { { activeEffect = { grantedEffect = timing_only_ge, statSet = timing_only_ge.statSets[1], level = 1 }, skillFlags = {} } } } }, 1)",
        'assert(#timing_hits == 0, "expected 0 hits for timing/cooldown/speed-only stats, got " .. tostring(#timing_hits))',
        "",
        "-- 2. Auto-retire: substantive guard stat triggers alone (excluding timing stat), and retires to 0 hits when mapped even if timing stat stays unmapped.",
        "local retire_ss = {",
        '  stats = { "test_custom_gain_X_guard", "test_custom_guard_duration_ms" },',
        "  levels = { [20] = { 1200, 4000 } },",
        "  statMap = {},",
        "}",
        'local retire_ge = { id = "RetireGuardTest", name = "Retire Guard", description = "Grants Guard.", statSets = { retire_ss } }',
        "local before_retire = USP.scan_unmapped_defensive_skill_stats({}, { player = { activeSkillList = { { activeEffect = { grantedEffect = retire_ge, statSet = retire_ss, level = 20 }, skillFlags = {} } } } }, 1)",
        'assert(#before_retire == 1, "expected 1 hit before mapping substantive stat")',
        'assert(#before_retire[1].unmappedDefensiveStats == 1 and before_retire[1].unmappedDefensiveStats[1].stat == "test_custom_gain_X_guard", "expected only substantive guard stat, not timing stat")',
        'retire_ss.statMap["test_custom_gain_X_guard"] = { mod = true }',
        "local after_retire = USP.scan_unmapped_defensive_skill_stats({}, { player = { activeSkillList = { { activeEffect = { grantedEffect = retire_ge, statSet = retire_ss, level = 20 }, skillFlags = {} } } } }, 1)",
        'assert(#after_retire == 0, "expected auto-retirement (0 hits) once substantive stat is mapped while timing stat remains unmapped")',
        "",
        "-- 3. Generic additionalGrantedEffectId1..3 traversal.",
        'data.skills["AddEff1"] = { id = "AddEff1", name = "Add1", statSets = {{ stats = {}, statMap = {} }} }',
        'data.skills["AddEff2"] = { id = "AddEff2", name = "Add2", statSets = {{ stats = {}, statMap = {} }} }',
        'data.skills["AddEff3"] = { id = "AddEff3", name = "Add3 Guard", description = "Grants Guard.", statSets = {{ stats = { "third_extra_gain_X_guard" }, levels = { [15] = { 900 } }, statMap = {} }} }',
        'local base_ge = { id = "BaseGem", name = "BaseGem", statSets = {{ stats = {}, statMap = {} }} }',
        "local add_build = { mainSocketGroup = 1, skillsTab = { socketGroupList = { {",
        '  enabled = true, set1 = true, set2 = true, gemList = { { enabled = true, nameSpec = "BaseGem", level = 15, grantedEffect = base_ge, gemData = { name = "BaseGem", grantedEffect = base_ge, additionalGrantedEffectId1 = "AddEff1", additionalGrantedEffectId2 = "AddEff2", additionalGrantedEffectId3 = "AddEff3" } } }',
        "} } } }",
        "local add_hits = USP.scan_unmapped_defensive_skill_stats(add_build, { player = { activeSkillList = {} } }, 1)",
        'assert(#add_hits == 1 and add_hits[1].skillName == "Add3 Guard", "expected additionalGrantedEffectId3 to be scanned")',
        "",
        "-- 4. Weapon-set filtering (inactive set1=false and Weapon 1 Swap skipped on active_ws=1, scanned on active_ws=2).",
        'local ws_ge = { id = "WsGuard", name = "WS Guard", description = "Grants Guard.", statSets = {{ stats = { "ws_swap_gain_X_guard" }, levels = { [10] = { 500 } }, statMap = {} }} }',
        "local ws_build = { mainSocketGroup = 1, skillsTab = { socketGroupList = {",
        '  { enabled = true, set1 = false, set2 = true, gemList = { { enabled = true, nameSpec = "WS Guard", level = 10, grantedEffect = ws_ge, gemData = { name = "WS Guard", grantedEffect = ws_ge } } } },',
        '  { enabled = true, slot = "Weapon 1 Swap", gemList = { { enabled = true, nameSpec = "WS Guard", level = 10, grantedEffect = ws_ge, gemData = { name = "WS Guard", grantedEffect = ws_ge } } } },',
        "} } }",
        "local ws1_hits = USP.scan_unmapped_defensive_skill_stats(ws_build, { player = { activeSkillList = {} } }, 1)",
        'assert(#ws1_hits == 0, "expected 0 hits on inactive WS1")',
        "local ws2_hits = USP.scan_unmapped_defensive_skill_stats(ws_build, { player = { activeSkillList = {} } }, 2)",
        'assert(#ws2_hits == 1 and ws2_hits[1].skillName == "WS Guard", "expected hit on active WS2")',
        "",
        'local f = assert(io.open(out_path, "wb"))',
        'f:write("{\\"ok\\":true}")',
        "f:close()",
      ].join("\n");
      fs.writeFileSync(runnerPath, luaScript, "utf8");

      const rc = runLuaHostCli([runnerPath, resolveGameDir(liveEngineDir)]);
      assert.equal(rc, 0, "Lua probe assertion runner must exit 0");
      assert.equal(fs.existsSync(outPath), true);
      assert.equal(fs.readFileSync(outPath, "utf8"), '{"ok":true}');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
