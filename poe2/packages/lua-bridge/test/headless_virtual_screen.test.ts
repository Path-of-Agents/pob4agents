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
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  BridgeClient,
  buildEngineLaunchSpec,
  isValidEngineDir,
  locatePoe2Assets,
  resolveGameDir,
} from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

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

function buildAssassinIntoTheShadowsXml(selectedEffectId?: number): string {
  const overrides =
    selectedEffectId !== undefined
      ? `\n      <Overrides>\n        <VariantOverride nodeId="11312" effectId="${selectedEffectId}"/>\n      </Overrides>\n    `
      : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Shadow" ascendClassName="Assassin" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="4" ascendClassId="1" nodes="44683,5162,25344,11312">${overrides}</Spec>
  </Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

function buildMasterAtArmsDefensiveStylesXml(selectedEffectId?: number): string {
  const overrides =
    selectedEffectId !== undefined
      ? `\n      <Overrides>\n        <VariantOverride nodeId="57008" effectId="${selectedEffectId}"/>\n      </Overrides>\n    `
      : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Duelist" ascendClassName="Master at Arms" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="3" ascendClassId="1" nodes="50986,62386,45394,30726,1276,57008">${overrides}</Spec>
  </Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

function extractNodeRedLines(probe: Record<string, unknown>, nodeId: number): string[] {
  const raw = ownValue(probe, "passives");
  assert.equal(isUnknownArray(raw), true, "expected passives array from red_text_probe");
  if (!isUnknownArray(raw)) {
    return [];
  }
  const lines: string[] = [];
  for (const entry of raw) {
    if (isRecord(entry) && readOptionalNumber(entry, "nodeId") === nodeId) {
      const line = readOptionalString(entry, "line");
      if (line !== undefined) {
        lines.push(line);
      }
    }
  }
  return lines;
}

describe("@pob4agents/lua-bridge headless GetVirtualScreenSize & variant red-text probes", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("keeps GetVirtualScreenSize scale-aware across #2788 Launch.lua, pre-#2788 Common.lua, and headless_runner fallback", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-vscreen-"));
    try {
      const luaDir = locatePoe2Assets().luaDir.replaceAll("\\", "/");
      // 1. Check active engine Launch.lua (#2788+) or pre-#2788 Modules/Common.lua fallback
      const launchBody = `
local cur_scale = 1
function GetTime() return 0 end
function SetMainObject(o) __mainObject__ = o end
function SetCallback() end
function GetScreenSize() return 1920, 1080 end
function GetScreenScale() return cur_scale end
function GetScriptPath() return game_dir end
function GetRuntimePath() return game_dir end
function GetUserPath() return game_dir end
function ConExecute() end
function ConPrintf() end
function SetWindowTitle() end
dofile(game_dir .. "/Launch.lua")
local source_loc = "launch"
if type(GetVirtualScreenSize) ~= "function" then
  source_loc = "common"
  local f = assert(io.open(game_dir .. "/Modules/Common.lua", "rb"))
  local src = f:read("*a"):gsub("\\r\\n", "\\n")
  f:close()
  local fn_src = src:match("(function%s+GetVirtualScreenSize%(%)%s.-\\nend)")
  assert(type(fn_src) == "string", "expected GetVirtualScreenSize in Launch.lua (#2788+) or Modules/Common.lua (pre-#2788)")
  assert(loadstring(fn_src))()
end
assert(type(GetVirtualScreenSize) == "function", "GetVirtualScreenSize must be callable")
local w1, h1 = GetVirtualScreenSize()
cur_scale = 2
local w2, h2 = GetVirtualScreenSize()
io.stdout:write(dkjson.encode({ source = source_loc, w1 = w1, h1 = h1, w2 = w2, h2 = h2 }), "\\n")
io.stdout:flush()
`;
      const launchRes = runLuajitHarness(liveEngineDir, runtimeDir, "vscreen-launch", launchBody);
      assert.ok(
        ownValue(launchRes, "source") === "launch" || ownValue(launchRes, "source") === "common",
      );
      assert.equal(ownValue(launchRes, "w1"), 1920);
      assert.equal(ownValue(launchRes, "h1"), 1080);
      assert.equal(ownValue(launchRes, "w2"), 960);
      assert.equal(ownValue(launchRes, "h2"), 540);

      // 2. End-to-end headless_runner.lua recovery when Launch.lua leaves GetVirtualScreenSize nil
      const fakeEng = path.join(runtimeDir, "fake-eng");
      const fakeGame = path.join(fakeEng, "PoE2");
      const fakeBridgeDir = path.join(fakeEng, "Data", "bridge");
      fs.mkdirSync(path.join(fakeGame, "lua"), { recursive: true });
      fs.mkdirSync(fakeBridgeDir, { recursive: true });
      const realGameDir = resolveGameDir(liveEngineDir);
      fs.copyFileSync(
        path.join(realGameDir, "lua", "dkjson.lua"),
        path.join(fakeGame, "lua", "dkjson.lua"),
      );
      fs.writeFileSync(
        path.join(fakeGame, "Launch.lua"),
        [
          "GetVirtualScreenSize = nil",
          "function GetScreenScale() return 2 end",
          "SetMainObject({ OnInit = function() end, OnFrame = function() end })",
          "",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(fakeBridgeDir, "bridge.lua"),
        [
          "PobToolsBridgeSetDispatcher(function(_method, _params)",
          "  local w, h = GetVirtualScreenSize()",
          "  return { ok = true, w = w, h = h }",
          "end)",
          'PobToolsBridgeEmit("gate_result", { ok = true })',
          "",
        ].join("\n"),
        "utf8",
      );
      for (const dll of ["lua51.dll", "zlib1.dll"]) {
        const srcDll = path.join(realGameDir, dll);
        if (fs.existsSync(srcDll)) {
          fs.copyFileSync(srcDll, path.join(fakeGame, dll));
        }
      }
      const realBinDir = path.join(path.resolve(liveEngineDir), "bin");
      if (process.platform !== "win32" && fs.existsSync(realBinDir)) {
        fs.symlinkSync(realBinDir, path.join(fakeEng, "bin"), "dir");
      }
      const spec = buildEngineLaunchSpec({
        engineDir: fakeEng,
        runtimeDir: path.join(runtimeDir, "fake-rt"),
        slotName: "vscreen-fallback",
      });
      const rawOut = execFileSync(spec.exe, [...spec.args], {
        cwd: spec.cwd,
        env: spec.env,
        input: '{"id":1,"method":"ping","params":{}}\n',
        encoding: "utf8",
        timeout: 20_000,
      });
      const linesOut = rawOut
        .split(/\r?\n/)
        .map((ln) => ln.trim())
        .filter((ln) => ln.length > 0);
      const rpcRespLine = linesOut.find((ln) => ln.includes('"id":1'));
      assert.ok(rpcRespLine !== undefined, `expected RPC response line, got ${rawOut}`);
      const rpcParsed: unknown = JSON.parse(rpcRespLine);
      assert.equal(isRecord(rpcParsed), true);
      const rpcResult = isRecord(rpcParsed) ? ownValue(rpcParsed, "result") : undefined;
      assert.equal(isRecord(rpcResult), true);
      if (isRecord(rpcResult)) {
        assert.equal(ownValue(rpcResult, "ok"), true);
        assert.equal(ownValue(rpcResult, "w"), 960);
        assert.equal(ownValue(rpcResult, "h"), 540);
      }

      // 3. Verify red_text_probe.lua mirrors real PassiveSpec contract:
      //    - unselected isMultipleChoiceVariant truncates at #nd.stats (even after ProcessStats strips isVariantName)
      //    - selected variant stores variantEffectId ONLY on spec.hashOverrides[nid] while allocNodes[nid].stats stays empty ({})
      //    - explicit isVariantName sentinel breaks immediately
      const variantBody = `
local build = {
  calcsTab = { mainEnv = { player = { output = {} } } },
  itemsTab = { items = {}, slots = {}, sockets = {}, activeItemSet = {} },
  skillsTab = { socketGroupList = {} },
  configTab = {},
  spec = {
    treeVersion = "1_0",
    curAscendClassName = "Master at Arms",
    hashOverrides = {
      [30727] = { variantEffectId = 19496 },
    },
    allocNodes = {
      [30726] = {
        id = 30726,
        dn = "Formative Years",
        type = "Notable",
        ascendancyName = "Master at Arms",
        allocMode = 0,
        isMultipleChoiceVariant = true,
        stats = { "Select a clever trick learned in your youth" },
        sd = {
          "Select a clever trick learned in your youth",
          "Blackguard Training",
          "Unparsed unselected variant line",
        },
        mods = {
          { extra = "Select a clever trick learned in your youth" },
          { extra = "Blackguard Training" },
          { extra = "Unparsed unselected variant line" },
        },
      },
      [30727] = {
        id = 30727,
        dn = "Blackguard Training",
        type = "Notable",
        ascendancyName = "Master at Arms",
        allocMode = 0,
        isMultipleChoiceVariant = true,
        stats = {},
        sd = { "Grants Skill: Blades of the Blackguard" },
        mods = { { extra = "Grants Skill: Blades of the Blackguard" } },
      },
      [30728] = {
        id = 30728,
        dn = "Variant Sentinel Node",
        type = "Notable",
        ascendancyName = "Master at Arms",
        allocMode = 0,
        sd = { "Base sentinel line", "Option Header", "Unselected trailing line" },
        mods = { { extra = "Base sentinel line" }, { isVariantName = true }, { extra = "Unselected trailing line" } },
      },
    },
  },
}
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  get_build = function() return build end,
}
local rtp = dofile(${JSON.stringify(`${luaDir}/red_text_probe.lua`)})
local res = rtp.rpc_handlers.red_text_probe({})
io.stdout:write(dkjson.encode({ passives = res.passives }), "\\n")
io.stdout:flush()
`;
      const variantRes = runLuajitHarness(liveEngineDir, runtimeDir, "variant-rtp", variantBody);
      const passivesRaw = ownValue(variantRes, "passives");
      assert.ok(Array.isArray(passivesRaw), "expected passives array from red_text_probe");
      const lines = passivesRaw
        .filter((entry): entry is Record<string, unknown> => isRecord(entry))
        .map((entry) => String(ownValue(entry, "line") ?? ""));
      assert.deepEqual(lines, [
        "Select a clever trick learned in your youth",
        "Grants Skill: Blades of the Blackguard",
        "Base sentinel line",
      ]);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("boots live headless_runner.lua with #2619 shield and preserves real <VariantOverride> red text without leaking unselected variants", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-vscreen-boot-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "vscreen-boot",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      const diag = await client.call("get_engine_diagnostics", {}, 20_000);
      assert.equal(readOptionalBoolean(diag, "ok"), true);
      const tlShield = ownValue(diag, "timeLostOverlapShield");
      assert.equal(isRecord(tlShield), true);
      if (isRecord(tlShield)) {
        assert.equal(
          readOptionalBoolean(tlShield, "installed") === true ||
            readOptionalBoolean(tlShield, "nativeFixed") === true,
          true,
          "expected #2619 Time-Lost overlap shield to mount or detect native fix cleanly",
        );
      }
      const stats = await client.call("get_stats", {}, 20_000);
      assert.equal(readOptionalBoolean(stats, "ok") ?? true, true);
      const statsBody = ownValue(stats, "stats");
      assert.equal(isRecord(statsBody), true);
      if (isRecord(statsBody)) {
        assert.ok((readOptionalNumber(statsBody, "Life") ?? 0) > 0);
      }

      // 1. Real <VariantOverride> on zero-base-stats node 57008 (Defensive Styles, Restraint effectId=60964).
      //    allocNodes[57008].stats is empty ({}), so variantEffectId MUST be detected via spec.hashOverrides[57008].
      await client.call(
        "import_code",
        { code: xmlToShareCode(buildMasterAtArmsDefensiveStylesXml(60964)), mode: "replace" },
        30_000,
      );
      const stylesSelected = extractNodeRedLines(
        await client.call("red_text_probe", {}, 20_000),
        57008,
      );
      assert.ok(
        stylesSelected.some((ln) => ln.includes("Prevent 0.5% of Life Loss from Hits per Rage")),
        `expected selected 57008 (empty base stats) red text not to be truncated, got ${JSON.stringify(stylesSelected)}`,
      );
      assert.equal(
        stylesSelected.some((ln) => ln.includes("Abundance") || ln.includes("Bait and Switch")),
        false,
        `must not leak unselected Defensive Styles variants, got ${JSON.stringify(stylesSelected)}`,
      );

      // Unselected 57008 (no <VariantOverride>): #2793 preview headers/lines must not leak (0 red lines).
      await client.call(
        "import_code",
        { code: xmlToShareCode(buildMasterAtArmsDefensiveStylesXml()), mode: "replace" },
        30_000,
      );
      const stylesUnselected = extractNodeRedLines(
        await client.call("red_text_probe", {}, 20_000),
        57008,
      );
      assert.deepEqual(
        stylesUnselected,
        [],
        `must not leak #2793 unselected variant headers/lines on 57008, got ${JSON.stringify(stylesUnselected)}`,
      );

      // 2. Real <VariantOverride> on non-empty-base-stats node 11312 (Into the Shadows, Veil of Night effectId=176).
      await client.call(
        "import_code",
        { code: xmlToShareCode(buildAssassinIntoTheShadowsXml(176)), mode: "replace" },
        30_000,
      );
      const selectedLines = extractNodeRedLines(
        await client.call("red_text_probe", {}, 20_000),
        11312,
      );
      assert.ok(
        selectedLines.includes("Deflected Hits do not break Stealth"),
        `expected selected Veil of Night red text on 11312, got ${JSON.stringify(selectedLines)}`,
      );
      assert.equal(
        selectedLines.some((ln) => ln.includes("Elusive Shade") || ln.includes("Deflect all Hits")),
        false,
        `must not leak unselected Elusive Shade lines when Veil of Night is selected, got ${JSON.stringify(selectedLines)}`,
      );

      // Unselected 11312 (no <VariantOverride>): #2793 preview headers/lines stay hidden.
      await client.call(
        "import_code",
        { code: xmlToShareCode(buildAssassinIntoTheShadowsXml()), mode: "replace" },
        30_000,
      );
      const unselectedLines = extractNodeRedLines(
        await client.call("red_text_probe", {}, 20_000),
        11312,
      );
      assert.equal(
        unselectedLines.some(
          (ln) =>
            ln.includes("Veil of Night") ||
            ln.includes("Elusive Shade") ||
            ln.includes("Deflected Hits") ||
            ln.includes("Deflect all Hits"),
        ),
        false,
        `must not leak #2793 unselected variant headers/lines on 11312, got ${JSON.stringify(unselectedLines)}`,
      );
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
