// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalString,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  BridgeClient,
  buildEngineLaunchSpec,
  isValidEngineDir,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";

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

function makeBuildXml(specsXml: string, activeSpec = "1"): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    '  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>',
    `  <Tree activeSpec="${activeSpec}">${specsXml}</Tree>`,
    '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
    '  <Items activeItemSet="1"><ItemSet id="1"/></Items>',
    '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
    "</PathOfBuilding2>",
  ].join("\n");
}

function extractWarningCodes(payload: Readonly<Record<string, unknown>>): string[] {
  const raw = ownValue(payload, "engineWarnings");
  if (!isUnknownArray(raw)) {
    return [];
  }
  const codes: string[] = [];
  for (const item of raw) {
    if (isRecord(item)) {
      const code = readOptionalString(item, "code");
      if (code !== undefined) {
        codes.push(code);
      }
    }
  }
  return codes;
}

function stagePartialSlimEngine(fullEngineDir: string, dstEngineDir: string): void {
  const srcGame = path.join(fullEngineDir, "PoE2");
  const dstGame = path.join(dstEngineDir, "PoE2");
  fs.mkdirSync(dstGame, { recursive: true });
  for (const entry of fs.readdirSync(srcGame, { withFileTypes: true })) {
    const srcPath = path.join(srcGame, entry.name);
    const dstPath = path.join(dstGame, entry.name);
    if (entry.name.toLowerCase() === "treedata" && entry.isDirectory()) {
      fs.mkdirSync(dstPath, { recursive: true });
      for (const treeEntry of fs.readdirSync(srcPath, { withFileTypes: true })) {
        if (/^0_[123]$/i.test(treeEntry.name)) {
          continue;
        }
        fs.cpSync(path.join(srcPath, treeEntry.name), path.join(dstPath, treeEntry.name), {
          recursive: true,
        });
      }
      continue;
    }
    fs.cpSync(srcPath, dstPath, { recursive: true });
  }
  fs.cpSync(path.join(fullEngineDir, "Data"), path.join(dstEngineDir, "Data"), {
    recursive: true,
  });
}

describe("@pob4agents/lua-bridge passive tree fallback shield", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("falls back cleanly in poe2_shields.lua when TreeData/<ver>/tree.lua is missing and reports actionable error if all trees are missing", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-shield-rt-"));
    const harnessDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-shield-lua-"));
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-shield-cwd-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      fs.mkdirSync(path.join(workDir, "TreeData", "0_1"), { recursive: true });
      fs.mkdirSync(path.join(workDir, "TreeData", "0_4"), { recursive: true });
      fs.mkdirSync(path.join(workDir, "TreeData", "0_5"), { recursive: true });
      fs.writeFileSync(path.join(workDir, "TreeData", "0_5", "tree.lua"), "return {}\n", "utf8");

      const script = `
local game_dir = (arg and arg[1] or "."):gsub("\\\\", "/")
_G.__POB_LUA_DIR = ${JSON.stringify(luaDir)}
package.path = game_dir .. "/lua/?.lua;" .. game_dir .. "/?.lua;" .. ${JSON.stringify(`${luaDir}/?.lua;`)} .. (package.path or "")
local dkjson = require("dkjson")
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  get_build = function() return nil end,
}
treeVersionList = { "0_1", "0_2", "0_3", "0_4", "0_5" }
latestTreeVersion = "0_5"
local radii_calls = {}
data = { setJewelRadiiGlobally = function(v) radii_calls[#radii_calls + 1] = v end }
local orig_calls = {}
launch = {
  main = {
    tree = { ["0_5"] = { version = "0_5", classes = {} } },
    LoadTree = function(self, ver)
      orig_calls[#orig_calls + 1] = ver
      if not self.tree[ver] then
        self.tree[ver] = { version = ver, classes = {} }
      end
      return self.tree[ver]
    end,
  },
}
TreeTabClass = { Load = function() return nil end }
local shields = dofile(${JSON.stringify(`${luaDir}/poe2_shields.lua`)})
shields.ensure_hooks()

-- 1. Missing 0_1 tree falls back to 0_5 instead of calling unguarded LoadTree -> PassiveTree page nil.
local t01 = launch.main:LoadTree("0_1")
local import_res = shields.attach_diagnostics("import_code", { buildName = "test" })
local build_file_res = shields.attach_diagnostics("load_build_file", { buildName = "test" })
local tree_data_res = shields.attach_diagnostics("tree_data", { ok = true })
local active_spec_res = shields.attach_diagnostics("set_active_spec", { ok = true })
local diag = shields.get_diagnostics()

-- 2. Once TreeData/0_1/tree.lua is restored on disk, LoadTree clears stale fallback cache and reloads real 0_1.
local f01 = assert(io.open("TreeData/0_1/tree.lua", "w"))
f01:write("return {}\\n")
f01:close()
local reloaded_01 = launch.main:LoadTree("0_1")

-- 3. TreeTabClass.Load resets per-load fallback warnings for a clean 0_5 load.
TreeTabClass.Load({}, {}, nil)
local t05 = launch.main:LoadTree("0_5")
local clean_res = shields.attach_diagnostics("import_code", { buildName = "clean" })
local orig_calls_before_recovery = {}
for i = 1, #orig_calls do orig_calls_before_recovery[i] = orig_calls[i] end

-- 3b. When a previously-aliased fallback target (0_5 -> 0_4) is restored on disk,
-- another missing version (0_1) falling back to 0_5 routes through LoadTree("0_5")
-- to evict the stale alias and load the real 0_5 tree.
os.remove("TreeData/0_5/tree.lua")
os.remove("TreeData/0_1/tree.lua")
local f04 = assert(io.open("TreeData/0_4/tree.lua", "w"))
f04:write("return {}\\n")
f04:close()
launch.main.tree = { ["0_4"] = { version = "0_4", classes = {} } }
local aliased_05 = launch.main:LoadTree("0_5")
local f05_restored = assert(io.open("TreeData/0_5/tree.lua", "w"))
f05_restored:write("return {}\\n")
f05_restored:close()
local recovered_via_01 = launch.main:LoadTree("0_1")
local cached_05_after = launch.main.tree["0_5"]

-- 4. When no tree exists anywhere, raise an actionable error instead of indexing nil page.
launch.main.tree = {}
os.remove("TreeData/0_5/tree.lua")
os.remove("TreeData/0_4/tree.lua")
os.remove("TreeData/0_1/tree.lua")
local ok_none, err_none = pcall(function() return launch.main:LoadTree("0_2") end)

io.stdout:write(dkjson.encode({
  fallbackVersion = t01 and t01.version or nil,
  reloaded01Version = reloaded_01 and reloaded_01.version or nil,
  origCalls = orig_calls_before_recovery,
  radiiCalls = radii_calls,
  importWarnings = import_res.engineWarnings or {},
  buildFileWarnings = build_file_res.engineWarnings or {},
  treeDataWarnings = tree_data_res.engineWarnings or {},
  activeSpecWarnings = active_spec_res.engineWarnings or {},
  cleanWarnings = clean_res.engineWarnings or {},
  aliased05Version = aliased_05 and aliased_05.version or nil,
  recoveredVia01Version = recovered_via_01 and recovered_via_01.version or nil,
  cached05AfterVersion = cached_05_after and cached_05_after.version or nil,
  shieldInstalled = diag.missingTreeFallbackShield and diag.missingTreeFallbackShield.installed or false,
  noneOk = ok_none,
  noneErr = tostring(err_none or ""),
}), "\\n")
io.stdout:flush()
`;
      fs.writeFileSync(path.join(harnessDir, "headless_runner.lua"), script, "utf8");
      const spec = buildEngineLaunchSpec({
        engineDir: liveEngineDir,
        runtimeDir,
        luaDir: harnessDir,
        slotName: "tree-shield-unit",
        env: process.env,
      });
      const out = execFileSync(spec.exe, [...spec.args], {
        cwd: workDir,
        env: spec.env,
        encoding: "utf8",
        timeout: 20_000,
      }).trim();
      const parsed: unknown = JSON.parse(out);
      assert.equal(isRecord(parsed), true);
      if (!isRecord(parsed)) {
        return;
      }
      assert.equal(ownValue(parsed, "fallbackVersion"), "0_5");
      assert.equal(ownValue(parsed, "reloaded01Version"), "0_1");
      assert.equal(ownValue(parsed, "shieldInstalled"), true);
      assert.deepEqual(ownValue(parsed, "origCalls"), ["0_5", "0_1", "0_5"]);
      assert.equal(ownValue(parsed, "aliased05Version"), "0_4");
      assert.equal(ownValue(parsed, "recoveredVia01Version"), "0_5");
      assert.equal(ownValue(parsed, "cached05AfterVersion"), "0_5");
      for (const key of [
        "importWarnings",
        "buildFileWarnings",
        "treeDataWarnings",
        "activeSpecWarnings",
      ]) {
        const list: unknown = ownValue(parsed, key);
        assert.equal(
          isUnknownArray(list) && list.length === 1,
          true,
          `expected one missing_tree_version_fallback warning in ${key}`,
        );
      }
      const cleanWarnings = ownValue(parsed, "cleanWarnings");
      assert.deepEqual(cleanWarnings, []);
      assert.equal(ownValue(parsed, "noneOk"), false);
      assert.match(
        String(ownValue(parsed, "noneErr") ?? ""),
        /TreeData\/0_2\/tree\.lua is missing/,
      );
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
      fs.rmSync(harnessDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("loads legacy 0_3, omitted treeVersion, and multi-spec builds without crashing on a partial slim engine", {
    skip: !hasRealEngine,
  }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-partial-slim-engine-"));
    const partialEngDir = path.join(tmp, "engine");
    const runtimeDir = path.join(tmp, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });
    try {
      stagePartialSlimEngine(liveEngineDir, partialEngDir);

      const scenarios: ReadonlyArray<{
        readonly label: string;
        readonly xml: string;
        readonly expectFallback: boolean;
      }> = [
        {
          label: "0_3 spec",
          xml: makeBuildXml(
            '<Spec treeVersion="0_3" classId="0" ascendClassId="1" nodes="50459"/>',
          ),
          expectFallback: true,
        },
        {
          label: "omitted treeVersion attribute",
          xml: makeBuildXml('<Spec classId="0" ascendClassId="1" nodes="50459"/>'),
          expectFallback: true,
        },
        {
          label: "multi-spec with 0_3 history and active 0_5",
          xml: makeBuildXml(
            '<Spec treeVersion="0_3" classId="0" ascendClassId="1" nodes="50459"/><Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828"/>',
            "2",
          ),
          expectFallback: true,
        },
        {
          label: "pure 0_5 spec",
          xml: makeBuildXml(
            '<Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828"/>',
          ),
          expectFallback: false,
        },
      ];

      for (const sc of scenarios) {
        const client = new BridgeClient({
          engineDir: partialEngDir,
          runtimeDir,
          slotName: "partial-slim",
          env: process.env,
        });
        try {
          const res = await client.call(
            "import_code",
            { code: xmlToShareCode(sc.xml), mode: "replace" },
            30_000,
          );
          const warnCodes = extractWarningCodes(res);
          assert.equal(
            warnCodes.includes("missing_tree_version_fallback"),
            sc.expectFallback,
            `${sc.label}: unexpected warning codes ${JSON.stringify(warnCodes)}`,
          );
          if (sc.label.includes("0_5")) {
            assert.equal(readOptionalString(res, "className"), "Ranger");
          }
        } finally {
          await client.close();
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
