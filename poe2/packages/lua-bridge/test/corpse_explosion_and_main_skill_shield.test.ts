// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue } from "@pob4agents/core";
import { buildEngineLaunchSpec, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";

function resolveEngineDirForShieldTest(): string {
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

function hasSystemLuajit(): boolean {
  try {
    execFileSync("luajit", ["-v"], { stdio: "ignore", timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

function runLuaSnippet(luaDir: string, engineDir: string, body: string): Record<string, unknown> {
  const script = `
local lua_dir = ${JSON.stringify(luaDir)}
_G.__POB_LUA_DIR = lua_dir
package.path = lua_dir .. "/?.lua;" .. (package.path or "")
local function json_str(s)
  return '"' .. tostring(s):gsub('\\\\', '\\\\\\\\'):gsub('"', '\\\\"'):gsub('\\n', '\\\\n') .. '"'
end
local function json_val(v)
  local t = type(v)
  if t == "boolean" or t == "number" then return tostring(v) end
  if t == "nil" then return "null" end
  if t == "string" then return json_str(v) end
  if t == "table" then
    local parts = {}
    for k, val in pairs(v) do
      parts[#parts + 1] = json_str(k) .. ":" .. json_val(val)
    end
    return "{" .. table.concat(parts, ",") .. "}"
  end
  return "null"
end
${body}
io.stdout:flush()
`;
  const harnessDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-shield-lua-"));
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-shield-rt-"));
  const file = path.join(harnessDir, "headless_runner.lua");
  try {
    fs.writeFileSync(file, script, "utf8");
    const env = { ...process.env };
    let out: string;
    if (engineDir.length > 0) {
      const spec = buildEngineLaunchSpec({
        engineDir,
        runtimeDir,
        luaDir: harnessDir,
        slotName: "corpse-explosion-shield-unit",
        env,
      });
      out = execFileSync(spec.exe, [...spec.args], {
        cwd: harnessDir,
        env: spec.env,
        encoding: "utf8",
        timeout: 20_000,
      }).trim();
    } else {
      out = execFileSync("luajit", [file], {
        cwd: harnessDir,
        env,
        encoding: "utf8",
        timeout: 20_000,
      }).trim();
    }
    const parsed: unknown = JSON.parse(out);
    assert.ok(isRecord(parsed), `Expected JSON object from Lua probe, got: ${out}`);
    return parsed;
  } finally {
    fs.rmSync(harnessDir, { recursive: true, force: true });
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
}

describe("corpse explosion (#2737) and BuildOutput mainSkill fallback shields", () => {
  it("populates mainEnv.player.mainSkill and itemWarnings when CalcsTab:BuildOutput throws", (t) => {
    const engineDir = resolveEngineDirForShieldTest();
    if (engineDir.length === 0 && !hasSystemLuajit()) {
      t.skip("No LuaJIT runtime available in this environment");
      return;
    }
    const assets = locatePoe2Assets();
    const res = runLuaSnippet(
      assets.luaDir,
      engineDir,
      `
package.loaded.pob_host = {
  now_ms = function() return 42 end,
  get_build = function() return nil end,
}
_G.CalcsTabClass = {
  BuildOutput = function(self)
    error("simulated #2737 corpseExplosionLifeMultiplier nil failure", 0)
  end,
}
local shields = dofile(lua_dir .. "/poe2_shields.lua")
shields.ensure_hooks()
local tab = setmetatable({}, { __index = _G.CalcsTabClass })
tab:BuildOutput()
-- Mirror Modules/Build.lua:2548, 2579, 2387, 2517 (RefreshStatList + InsertItemWarnings)
local ok_refresh, err_refresh = pcall(function()
  local _a = tab.mainEnv.player.mainSkill.infoMessage
  local _b = tab.mainEnv.player.mainSkill.activeEffect.statSet.skillFlags.disable
  local _c = tab.mainEnv.itemWarnings.jewelLimitWarning
  return _a == nil and _b == nil and _c == nil
end)
local diag = shields.get_diagnostics()
io.write(json_val({
  okRefresh = ok_refresh,
  errRefresh = err_refresh,
  triggered = diag.mainOutputShield.triggered,
  recovered = diag.mainOutputShield.recovered,
  hasMainOutput = type(tab.mainOutput) == "table",
  hasCalcsOutput = type(tab.calcsOutput) == "table",
}))
`,
    );

    assert.equal(
      ownValue(res, "okRefresh"),
      true,
      `RefreshStatList check failed: ${String(ownValue(res, "errRefresh"))}`,
    );
    assert.equal(ownValue(res, "triggered"), true);
    assert.equal(ownValue(res, "recovered"), true);
    assert.equal(ownValue(res, "hasMainOutput"), true);
    assert.equal(ownValue(res, "hasCalcsOutput"), true);
  });

  it("patches broken #2737 Frozen Spite and Bone Shrapnel definitions and auto-retires on fixed upstream data", (t) => {
    const engineDir = resolveEngineDirForShieldTest();
    if (engineDir.length === 0 && !hasSystemLuajit()) {
      t.skip("No LuaJIT runtime available in this environment");
      return;
    }
    const assets = locatePoe2Assets();

    // 1. Broken dcfa74d121b8-era skill tables -> shield installs and repairs both skills.
    const patched = runLuaSnippet(
      assets.luaDir,
      engineDir,
      `
_G.data = {
  skills = {
    TriggeredSupportFrozenSpiteIceFragmentPlayer = {
      statSets = {
        [1] = {
          statMap = {
            ["support_frozen_spite_%_enemy_maximum_life_dealt_as_cold_damage"] = {
              { name = "SkillData", value = { key = "corpseExplosionLifeMultiplier" } },
              div = 100,
            },
          },
        },
      },
    },
    TriggeredBoneShrapnelPlayer = {
      statSets = {
        [1] = {
          statMap = {
            ["support_bone_shrapnel_physical_damage_equal_to_%_monster_life"] = {
              { name = "SkillData", value = { key = "corpseExplosionLifeMultiplier" } },
              div = 100,
            },
          },
          baseMods = {
            { name = "SkillData", value = { key = "explodeCorpse", value = true } },
            { name = "SkillData", value = { key = "corpseExplosionDamageType", value = "Physical" } },
            { name = "DummyKeep", value = 1 },
          },
        },
      },
    },
  },
}
local CE = dofile(lua_dir .. "/poe2_corpse_explosion_shield.lua")
local mod = CE.create()
local installed = mod.ensure_hooks()
local diag = mod.get_diagnostics()
local fs_sm = _G.data.skills.TriggeredSupportFrozenSpiteIceFragmentPlayer.statSets[1].statMap
local bs_ss = _G.data.skills.TriggeredBoneShrapnelPlayer.statSets[1]
io.write(json_val({
  installed = installed,
  upstreamFixed = diag.upstreamFixed,
  frozenSpitePatched = diag.frozenSpitePatched,
  boneShrapnelPatched = diag.boneShrapnelPatched,
  hasNewFrozenKey = fs_sm["ice_fragments_%_enemy_maximum_life_dealt_as_secondary_cold_damage"] ~= nil,
  hasOldFrozenKey = fs_sm["support_frozen_spite_%_enemy_maximum_life_dealt_as_cold_damage"] ~= nil,
  hasOldBoneKey = bs_ss.statMap["support_bone_shrapnel_physical_damage_equal_to_%_monster_life"] ~= nil,
  remainingBoneBaseMods = #bs_ss.baseMods,
  keptBoneModName = bs_ss.baseMods[1] and bs_ss.baseMods[1].name or "",
}))
`,
    );

    assert.equal(ownValue(patched, "installed"), true);
    assert.equal(ownValue(patched, "upstreamFixed"), false);
    assert.equal(ownValue(patched, "frozenSpitePatched"), true);
    assert.equal(ownValue(patched, "boneShrapnelPatched"), true);
    assert.equal(ownValue(patched, "hasNewFrozenKey"), true);
    assert.equal(ownValue(patched, "hasOldFrozenKey"), false);
    assert.equal(ownValue(patched, "hasOldBoneKey"), false);
    assert.equal(ownValue(patched, "remainingBoneBaseMods"), 1);
    assert.equal(ownValue(patched, "keptBoneModName"), "DummyKeep");

    // 2. Fixed c5f803d8959c / 63297b17c6e2-era skill tables -> shield auto-retires with zero mutations.
    const retired = runLuaSnippet(
      assets.luaDir,
      engineDir,
      `
_G.data = {
  skills = {
    TriggeredSupportFrozenSpiteIceFragmentPlayer = {
      statSets = {
        [1] = {
          statMap = {
            ["ice_fragments_%_enemy_maximum_life_dealt_as_secondary_cold_damage"] = {
              { name = "SkillData", value = { key = "corpseExplosionLifeMultiplier" } },
              div = 100,
            },
          },
        },
      },
    },
    TriggeredBoneShrapnelPlayer = {
      statSets = {
        [1] = {
          baseFlags = { hit = true, area = true },
        },
      },
    },
  },
}
local CE = dofile(lua_dir .. "/poe2_corpse_explosion_shield.lua")
local mod = CE.create()
local installed = mod.ensure_hooks()
local diag = mod.get_diagnostics()
io.write(json_val({
  installed = installed,
  upstreamFixed = diag.upstreamFixed,
  bypassReason = diag.bypassReason,
  frozenSpitePatched = diag.frozenSpitePatched,
  boneShrapnelPatched = diag.boneShrapnelPatched,
}))
`,
    );

    assert.equal(ownValue(retired, "installed"), false);
    assert.equal(ownValue(retired, "upstreamFixed"), true);
    assert.equal(ownValue(retired, "bypassReason"), "upstream_fixed");
    assert.equal(ownValue(retired, "frozenSpitePatched"), false);
    assert.equal(ownValue(retired, "boneShrapnelPatched"), false);
  });
});
