// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { checkAssetLuaEnvNamespace } from "../src/rules_lua.js";

function withLuaAssets(
  files: Readonly<Record<string, string>>,
  fn: (rootDir: string) => void,
): void {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-arch-lint-lua-"));
  try {
    for (const [name, content] of Object.entries(files)) {
      const fullPath = path.join(rootDir, "assets", "lua", name);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, "utf8");
    }
    fn(rootDir);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
}

describe("arch-lint env-namespace rule", () => {
  it("accepts bridge scripts that name only POB2_* variables", () => {
    withLuaAssets(
      {
        "runner.lua": [
          'local root = os.getenv("POB2_ENGINE_ROOT")',
          "-- PoE1 reads POB_LANG; this script never does.",
          'local lang = os.getenv("POB2_LANG") or "zh-CN"',
          'local host = require("pob_host")',
          "",
        ].join("\n"),
      },
      (rootDir) => {
        assert.deepEqual(checkAssetLuaEnvNamespace(rootDir), []);
      },
    );
  });

  it("rejects every PoE1 POB_* name, however the script reads it, with file and line", () => {
    withLuaAssets(
      {
        "runner.lua": [
          'local root = os.getenv("POB2_ENGINE_ROOT") or os.getenv("POB_ENGINE_ROOT")',
          "local w = tonumber(os.getenv( 'POB_ZH_HEADLESS_W' )) or 1920",
          'local on = is_truthy_env("POB_DISABLE_X")',
          'local getenv = os.getenv; local l = getenv "POB_LANG"',
          "local raw = os.getenv([[POB_RAW]])",
          '--[[ note ]] local late = os.getenv("POB_AFTER_COMMENT")',
          '--[==[ note ]==] local deep = os.getenv("POB_AFTER_LEVEL")',
          '-- os.getenv("POB_IN_COMMENT")',
          "",
        ].join("\r\n"),
        "sub/nested.lua": 'return os.getenv("POB_NESTED")\n',
        "notes.txt": 'os.getenv("POB_LANG")\n',
      },
      (rootDir) => {
        const found = checkAssetLuaEnvNamespace(rootDir);
        assert.deepEqual(
          found.map((v) => [v.rule, v.file, v.line, v.message.split("'")[1]]),
          [
            ["env-namespace", "assets/lua/runner.lua", 1, "POB_ENGINE_ROOT"],
            ["env-namespace", "assets/lua/runner.lua", 2, "POB_ZH_HEADLESS_W"],
            ["env-namespace", "assets/lua/runner.lua", 3, "POB_DISABLE_X"],
            ["env-namespace", "assets/lua/runner.lua", 4, "POB_LANG"],
            ["env-namespace", "assets/lua/runner.lua", 5, "POB_RAW"],
            ["env-namespace", "assets/lua/runner.lua", 6, "POB_AFTER_COMMENT"],
            ["env-namespace", "assets/lua/runner.lua", 7, "POB_AFTER_LEVEL"],
            ["env-namespace", "assets/lua/runner.lua", 8, "POB_IN_COMMENT"],
            ["env-namespace", "assets/lua/sub/nested.lua", 1, "POB_NESTED"],
          ],
        );
      },
    );
  });

  it("is silent when the repo has no assets/lua directory", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-arch-lint-lua-none-"));
    try {
      assert.deepEqual(checkAssetLuaEnvNamespace(rootDir), []);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
});
