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

function buildSkillsTabShieldLuaHarness(luaDir: string): string {
  return `
local lua_dir = ${JSON.stringify(luaDir)}
_G.__POB_LUA_DIR = lua_dir
package.path = lua_dir .. "/?.lua;" .. (package.path or "")
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  get_build = function() return nil end,
}

local function json_str(s)
  return '"' .. tostring(s):gsub("\\\\", "\\\\\\\\"):gsub('"', '\\\\"'):gsub("\\n", "\\\\n") .. '"'
end
local function json_encode(v)
  local t = type(v)
  if t == "nil" then return "null" end
  if t == "boolean" or t == "number" then return tostring(v) end
  if t == "string" then return json_str(v) end
  if t == "table" then
    local n = #v
    if n > 0 or next(v) == nil then
      local is_arr = true
      for k in pairs(v) do
        if type(k) ~= "number" or k < 1 or k > n or math.floor(k) ~= k then
          is_arr = false
          break
        end
      end
      if is_arr then
        local parts = {}
        for i = 1, n do parts[i] = json_encode(v[i]) end
        return "[" .. table.concat(parts, ",") .. "]"
      end
    end
    local parts = {}
    for k, val in pairs(v) do
      parts[#parts + 1] = json_str(k) .. ":" .. json_encode(val)
    end
    return "{" .. table.concat(parts, ",") .. "}"
  end
  return "null"
end

GlobalGemAssignments = { StaleKey = { count = 99 } }
wipeTable = function(tbl)
  for k in pairs(tbl) do tbl[k] = nil end
end
SkillsTabClass = {
  UpdateGlobalGemCountAssignments = function()
    error("unwrapped SkillsTabClass:UpdateGlobalGemCountAssignments should not run")
  end,
}

local shields = dofile(lua_dir .. "/poe2_shields.lua")
local diag_before = shields.get_diagnostics()
shields.ensure_hooks()
local diag_after = shields.get_diagnostics()

local function make_normal_group(idx, extra_gems)
  local gems = {
    {
      enabled = true,
      grantedEffect = { support = false, isLineage = false },
      gemData = {
        name = "Active Skill " .. tostring(idx),
        grantedEffect = { support = false, isLineage = false },
      },
    },
  }
  for _, g in ipairs(extra_gems or {}) do
    gems[#gems + 1] = g
  end
  return {
    enabled = true,
    displayLabel = "Normal " .. tostring(idx),
    gemList = gems,
  }
end

local lineage_support = {
  enabled = true,
  grantedEffect = { support = true, isLineage = true },
  gemData = {
    name = "Dialla's Desire",
    grantedEffect = { support = true, isLineage = true },
  },
}
local normal_support = {
  enabled = true,
  grantedEffect = { support = true, isLineage = false },
  gemData = {
    name = "Overreach",
    grantedEffect = { support = true, isLineage = false },
  },
}

local groups = {}
-- 9 normal enabled active skill groups (Normal 1 also sockets a Lineage support)
groups[#groups + 1] = make_normal_group(1, { lineage_support })
for i = 2, 9 do
  groups[#groups + 1] = make_normal_group(i)
end

-- Disabled normal group must not count
groups[#groups + 1] = {
  enabled = false,
  displayLabel = "Disabled Active",
  gemList = {
    {
      enabled = true,
      grantedEffect = { support = false },
      gemData = { name = "Disabled Skill", grantedEffect = { support = false } },
    },
  },
}

-- Support-only companion group linked to Weapon 1 (must NOT count toward GemGroupCount, MUST track Lineage)
groups[#groups + 1] = {
  enabled = true,
  slot = "Weapon 1",
  displayLabel = "Gemini Surge (Supports)",
  gemList = { normal_support, lineage_support },
}

-- Item-sourced and tree-sourced groups (must NOT count toward GemGroupCount)
groups[#groups + 1] = {
  enabled = true,
  slot = "Weapon 1",
  source = "Item:1:Double Vision, Runemastered Dyad Crossbow",
  displayLabel = "Gemini Surge",
  gemList = {
    {
      enabled = true,
      grantedEffect = { support = false },
      gemData = { name = "Gemini Surge", grantedEffect = { support = false } },
    },
  },
}
groups[#groups + 1] = {
  enabled = true,
  source = "Tree:11641",
  displayLabel = "Virtuous Barrier",
  gemList = {
    {
      enabled = true,
      grantedEffect = { support = false },
      gemData = { name = "Virtuous Barrier", grantedEffect = { support = false } },
    },
  },
}

-- Unsourced groups whose gems carry fromItem / fromTree / fromNode / grantedEffect.fromItem / fromTree
for _, flags in ipairs({
  { fromItem = true },
  { fromTree = true },
  { fromNode = true },
  { grantedEffect = { support = false, fromItem = true } },
  { grantedEffect = { support = false, fromTree = true } },
}) do
  groups[#groups + 1] = {
    enabled = true,
    displayLabel = "Granted Flag Group",
    gemList = {
      {
        enabled = true,
        fromItem = flags.fromItem,
        fromTree = flags.fromTree,
        fromNode = flags.fromNode,
        grantedEffect = flags.grantedEffect or { support = false },
      },
    },
  }
end

local tab = { socketGroupList = groups }
SkillsTabClass.UpdateGlobalGemCountAssignments(tab)
-- Re-run once to confirm idempotency and stale-key wiping
SkillsTabClass.UpdateGlobalGemCountAssignments(tab)

local lineage_entry = GlobalGemAssignments["Dialla's Desire"]
local normal_sup_entry = GlobalGemAssignments["Overreach"]

io.stdout:write(json_encode({
  installedBefore = diag_before.skillsTabShield and diag_before.skillsTabShield.installed or false,
  installedAfter = diag_after.skillsTabShield and diag_after.skillsTabShield.installed or false,
  staleCleared = GlobalGemAssignments["StaleKey"] == nil,
  gemGroupCount = GlobalGemAssignments["GemGroupCount"],
  lineageCount = lineage_entry and lineage_entry.count or 0,
  lineageFlag = lineage_entry and lineage_entry.lineage or false,
  lineageSupportFlag = lineage_entry and lineage_entry.support or false,
  lineageGroups = lineage_entry and lineage_entry.groups or {},
  normalSupportCount = normal_sup_entry and normal_sup_entry.count or 0,
  normalSupportLineage = normal_sup_entry and normal_sup_entry.lineage or false,
}), "\\n")
io.stdout:flush()
`;
}

describe("@pob4agents/lua-bridge SkillsTab GemGroupCount shield", () => {
  it("exposes skillsTabShield diagnostics and upstream 0.23.1 alignment contract in poe2_shields.lua", () => {
    const assets = locatePoe2Assets();
    const shieldText = fs.readFileSync(path.join(assets.luaDir, "poe2_shields.lua"), "utf8");
    assert.match(shieldText, /Classes\/SkillsTab\.lua:1570-1608/);
    assert.match(shieldText, /skillsTabShield\s*=\s*\{\s*installed\s*=\s*false\s*\}/);
    assert.match(
      shieldText,
      /skillsTabShield\s*=\s*\{\s*installed\s*=\s*state\.skillsTabShield\.installed/,
    );
    assert.match(shieldText, /wrap_skills_tab_class\(\)/);
    assert.match(shieldText, /GlobalGemAssignments\["GemGroupCount"\]/);
  });

  const engineDir = resolveEngineDirForShieldTest();
  const useSystemLuajit = engineDir.length === 0 && hasSystemLuajit();
  const canRunLua = engineDir.length > 0 || useSystemLuajit;

  it("executes poe2_shields.lua in LuaJIT to verify diagnostics, companion/source/granted exclusions, 9 normal groups, and Lineage tracking", {
    skip: !canRunLua,
  }, () => {
    const assets = locatePoe2Assets();
    const luaDir = assets.luaDir.replaceAll("\\", "/");
    const script = buildSkillsTabShieldLuaHarness(luaDir);
    const harnessDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skills-shield-lua-"));
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skills-shield-rt-"));
    try {
      const scriptPath = path.join(harnessDir, "headless_runner.lua");
      fs.writeFileSync(scriptPath, script, "utf8");
      let rawOut: string;
      if (engineDir.length > 0) {
        const spec = buildEngineLaunchSpec({
          engineDir,
          runtimeDir,
          luaDir: harnessDir,
          slotName: "skills-tab-shield-unit",
          env: process.env,
        });
        rawOut = execFileSync(spec.exe, [...spec.args], {
          cwd: harnessDir,
          env: spec.env,
          encoding: "utf8",
          timeout: 20_000,
        }).trim();
      } else {
        rawOut = execFileSync("luajit", [scriptPath], {
          cwd: harnessDir,
          encoding: "utf8",
          timeout: 20_000,
        }).trim();
      }
      const parsed: unknown = JSON.parse(rawOut);
      assert.equal(isRecord(parsed), true);
      if (!isRecord(parsed)) {
        return;
      }
      assert.equal(ownValue(parsed, "installedBefore"), false);
      assert.equal(ownValue(parsed, "installedAfter"), true);
      assert.equal(ownValue(parsed, "staleCleared"), true);
      assert.equal(ownValue(parsed, "gemGroupCount"), 9);
      assert.equal(ownValue(parsed, "lineageFlag"), true);
      assert.equal(ownValue(parsed, "lineageSupportFlag"), true);
      assert.equal(ownValue(parsed, "lineageCount"), 2);
      assert.deepEqual(ownValue(parsed, "lineageGroups"), ["Normal 1", "Gemini Surge (Supports)"]);
      assert.equal(ownValue(parsed, "normalSupportCount"), 1);
      assert.equal(ownValue(parsed, "normalSupportLineage"), false);
    } finally {
      fs.rmSync(harnessDir, { recursive: true, force: true });
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
