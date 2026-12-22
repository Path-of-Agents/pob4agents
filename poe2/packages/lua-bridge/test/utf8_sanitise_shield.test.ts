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

function runLuaProbe(
  luaDir: string,
  engineDir: string,
  body: string,
  envOverrides?: Readonly<Record<string, string | undefined>>,
): Record<string, unknown> {
  const script = `
local lua_dir = ${JSON.stringify(luaDir)}
_G.__POB_LUA_DIR = lua_dir
package.path = lua_dir .. "/?.lua;" .. (package.path or "")
local function from_hex(h)
  return (h:gsub("%x%x", function(cc)
    return string.char(tonumber(cc, 16))
  end))
end
local function to_hex(s)
  if s == nil then return nil end
  return (s:gsub(".", function(c)
    return string.format("%02x", c:byte())
  end))
end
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
  const harnessDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-utf8-shield-lua-"));
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-utf8-shield-rt-"));
  const file = path.join(harnessDir, "headless_runner.lua");
  try {
    fs.writeFileSync(file, script, "utf8");
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (envOverrides !== undefined) {
      for (const [k, v] of Object.entries(envOverrides)) {
        if (v === undefined) {
          delete env[k];
        } else {
          env[k] = v;
        }
      }
    }
    let out: string;
    if (engineDir.length > 0) {
      const spec = buildEngineLaunchSpec({
        engineDir,
        runtimeDir,
        luaDir: harnessDir,
        slotName: "utf8-sanitise-shield-unit",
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

interface SanitiseCase {
  readonly id: string;
  readonly inputHex: string;
  readonly expectedHex: string;
}

function utf8Hex(text: string): string {
  return Buffer.from(text, "utf8").toString("hex");
}

const TABLE_CASES: readonly SanitiseCase[] = [
  {
    id: "ascii_fast_path",
    inputHex: utf8Hex("Slipstrike Vest +120 to maximum Life"),
    expectedHex: utf8Hex("Slipstrike Vest +120 to maximum Life"),
  },
  {
    id: "valid_2byte_cyrillic_and_latin_e_acute",
    inputHex: utf8Hex("Café Привет ü"),
    expectedHex: utf8Hex("Café Привет ü"),
  },
  {
    id: "valid_3byte_cjk_rare_name",
    inputHex: utf8Hex("Rarity: RARE\n乱世 保身\nSlipstrike Vest"),
    expectedHex: utf8Hex("Rarity: RARE\n乱世 保身\nSlipstrike Vest"),
  },
  {
    id: "valid_4byte_emoji_and_ext_b_cjk",
    inputHex: utf8Hex("🔥 𠮷 乱世 保身"),
    expectedHex: utf8Hex("🔥 𠮷 乱世 保身"),
  },
  {
    id: "markup_stripping_preserves_utf8",
    inputHex: utf8Hex("<item>乱世 保身</item> <color>Test</color>"),
    expectedHex: utf8Hex("乱世 保身 Test"),
  },
  {
    id: "unicode_dashes_and_bullets_folded",
    inputHex: utf8Hex("\u2010\u2011\u2012\u2013\u2014\u2015\u2212 \u2022 Bullet \u2022Item"),
    expectedHex: utf8Hex("------- Bullet Item"),
  },
  {
    id: "latin_accents_folded_like_upstream",
    inputHex: utf8Hex("Mjölner Doppelgänger Víper Mór"),
    expectedHex: utf8Hex("Mjolner Doppelganger Viper Mor"),
  },
  {
    id: "win1252_single_bytes_150_151_228_246_mixed_with_cjk",
    // "a" + 0x96(150) + "b" + 0x97(151) + "c " + "乱世 保身" + " M" + 0xE4(228) + "nner k" + 0xF6(246) + "nnen"
    inputHex: `${utf8Hex("a")}96${utf8Hex("b")}97${utf8Hex("c 乱世 保身 M")}e4${utf8Hex("nner k")}f6${utf8Hex("nnen")}`,
    expectedHex: utf8Hex("a-b-c 乱世 保身 Manner konnen"),
  },
  {
    id: "truncated_2byte_3byte_4byte_sequences",
    // 0xC2 (trunc 2B), " ", 0xE4 0xB9 (0xE4=228 -> 'a', 0xB9 -> '?'), " ", 0xE5 0xB9 ('??'), " ", 0xF0 0x9F 0x94 ('???')
    inputHex: `c2${utf8Hex(" ")}e4b9${utf8Hex(" ")}e5b9${utf8Hex(" ")}f09f94`,
    expectedHex: utf8Hex("? a? ?? ???"),
  },
  {
    id: "stray_continuation_overlong_surrogate_and_above_u10ffff",
    // 0x80 ('?'), " ", 0xC0 0xAF ('??'), " ", 0xE0 0x80 0xAF ('???'), " ", 0xED 0xA0 0x80 (surrogate '???'), " ", 0xF4 0x90 0x80 0x80 ('????')
    inputHex: `80${utf8Hex(" ")}c0af${utf8Hex(" ")}e080af${utf8Hex(" ")}eda080${utf8Hex(" ")}f4908080`,
    expectedHex: utf8Hex("? ?? ??? ??? ????"),
  },
];

describe("poe2_utf8_sanitise_shield.lua table-driven unit tests (engine-independent)", () => {
  it("installs over legacy Windows-1252 sanitiseText and satisfies all UTF-8 / Win1252 / markup / accent cases", (t) => {
    const engineDir = resolveEngineDirForShieldTest();
    if (engineDir.length === 0 && !hasSystemLuajit()) {
      t.skip("No LuaJIT runtime available in this environment");
      return;
    }
    const assets = locatePoe2Assets();
    const casesLua = TABLE_CASES.map(
      (c) => `{ id = ${JSON.stringify(c.id)}, inputHex = ${JSON.stringify(c.inputHex)} }`,
    ).join(",\n  ");
    const res = runLuaProbe(
      assets.luaDir,
      engineDir,
      `
_G.sanitiseText = function(text)
  if not text then return nil end
  return text
    :gsub("\\150", "-")
    :gsub("\\151", "-")
    :gsub("\\228", "a")
    :gsub("\\246", "o")
    :gsub("[\\128-\\255]", "?")
end
local mod = dofile(lua_dir .. "/poe2_utf8_sanitise_shield.lua")
local shield = mod.create()
local installed_first = shield.ensure_hooks()
local installed_second = shield.ensure_hooks()
local diag = shield.get_diagnostics()
local cases = {
  ${casesLua}
}
local outputs = {}
for _, c in ipairs(cases) do
  outputs[c.id] = to_hex(_G.sanitiseText(from_hex(c.inputHex)))
end
io.write(json_val({
  installedFirst = installed_first,
  installedSecond = installed_second,
  installed = diag.installed,
  upstreamFixed = diag.upstreamFixed,
  bypassReason = diag.bypassReason,
  nilIsNil = (_G.sanitiseText(nil) == nil),
  outputs = outputs,
}))
`,
      { POB2_DISABLE_UTF8_SANITISE_SHIELD: undefined },
    );

    assert.equal(ownValue(res, "installedFirst"), true);
    assert.equal(ownValue(res, "installedSecond"), true);
    assert.equal(ownValue(res, "installed"), true);
    assert.equal(ownValue(res, "upstreamFixed"), false);
    assert.equal(ownValue(res, "bypassReason"), undefined);
    assert.equal(ownValue(res, "nilIsNil"), true);

    const outputs = ownValue(res, "outputs");
    assert.ok(isRecord(outputs), "Expected outputs map");
    for (const tc of TABLE_CASES) {
      const actualHex: unknown = ownValue(outputs, tc.id);
      assert.equal(
        actualHex,
        tc.expectedHex,
        `Case '${tc.id}' mismatch: expected hex ${tc.expectedHex} (${Buffer.from(tc.expectedHex, "hex").toString("utf8")}), got ${String(actualHex)}`,
      );
    }
  });

  it("honors POB2_DISABLE_UTF8_SANITISE_SHIELD=1 without patching _G.sanitiseText", (t) => {
    const engineDir = resolveEngineDirForShieldTest();
    if (engineDir.length === 0 && !hasSystemLuajit()) {
      t.skip("No LuaJIT runtime available in this environment");
      return;
    }
    const assets = locatePoe2Assets();
    const res = runLuaProbe(
      assets.luaDir,
      engineDir,
      `
local sentinel_called = false
local orig = function(text)
  sentinel_called = true
  return "LEGACY_ORIG"
end
_G.sanitiseText = orig
local mod = dofile(lua_dir .. "/poe2_utf8_sanitise_shield.lua")
local shield = mod.create()
local hooked = shield.ensure_hooks()
local diag = shield.get_diagnostics()
local sample = _G.sanitiseText("probe")
io.write(json_val({
  hooked = hooked,
  installed = diag.installed,
  upstreamFixed = diag.upstreamFixed,
  bypassReason = diag.bypassReason,
  sameFn = (_G.sanitiseText == orig),
  sentinelCalled = sentinel_called,
  sample = sample,
}))
`,
      { POB2_DISABLE_UTF8_SANITISE_SHIELD: "1" },
    );

    assert.equal(ownValue(res, "hooked"), false);
    assert.equal(ownValue(res, "installed"), false);
    assert.equal(ownValue(res, "upstreamFixed"), false);
    assert.equal(ownValue(res, "bypassReason"), "env_disabled");
    assert.equal(ownValue(res, "sameFn"), true);
    assert.equal(ownValue(res, "sentinelCalled"), true);
    assert.equal(ownValue(res, "sample"), "LEGACY_ORIG");
  });

  it("auto-retires with upstreamFixed=true when upstream _G.sanitiseText already preserves UTF-8", (t) => {
    const engineDir = resolveEngineDirForShieldTest();
    if (engineDir.length === 0 && !hasSystemLuajit()) {
      t.skip("No LuaJIT runtime available in this environment");
      return;
    }
    const assets = locatePoe2Assets();
    const res = runLuaProbe(
      assets.luaDir,
      engineDir,
      `
local orig = function(text)
  return text
end
_G.sanitiseText = orig
local mod = dofile(lua_dir .. "/poe2_utf8_sanitise_shield.lua")
local shield = mod.create()
local hooked_first = shield.ensure_hooks()
local hooked_second = shield.ensure_hooks()
local diag = shield.get_diagnostics()
io.write(json_val({
  hookedFirst = hooked_first,
  hookedSecond = hooked_second,
  installed = diag.installed,
  upstreamFixed = diag.upstreamFixed,
  bypassReason = diag.bypassReason,
  sameFn = (_G.sanitiseText == orig),
}))
`,
      { POB2_DISABLE_UTF8_SANITISE_SHIELD: undefined },
    );

    assert.equal(ownValue(res, "hookedFirst"), false);
    assert.equal(ownValue(res, "hookedSecond"), false);
    assert.equal(ownValue(res, "installed"), false);
    assert.equal(ownValue(res, "upstreamFixed"), true);
    assert.equal(ownValue(res, "bypassReason"), "upstream_fixed");
    assert.equal(ownValue(res, "sameFn"), true);
  });
});
