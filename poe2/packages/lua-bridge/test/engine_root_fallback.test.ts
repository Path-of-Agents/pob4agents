// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME } from "@pob4agents/core";
import { isValidEngineDir, resolveEngineRoot } from "../src/index.js";

function createFakeWinEngine(engineDir: string): void {
  fs.mkdirSync(path.join(engineDir, "PoE2"), { recursive: true });
  fs.mkdirSync(path.join(engineDir, "Data", "bridge"), { recursive: true });
  fs.writeFileSync(path.join(engineDir, "PoE2", "Launch.lua"), "-- stub\n", "utf8");
  fs.writeFileSync(path.join(engineDir, "PoE2", "lua51.dll"), "stub", "utf8");
  fs.writeFileSync(path.join(engineDir, "PoE2", "zlib1.dll"), "stub", "utf8");
  fs.writeFileSync(path.join(engineDir, "Data", "bridge", "bridge.lua"), "-- stub\n", "utf8");
}

function createFakePosixEngine(engineDir: string): void {
  fs.mkdirSync(path.join(engineDir, "PoE2"), { recursive: true });
  fs.mkdirSync(path.join(engineDir, "Data", "bridge"), { recursive: true });
  fs.mkdirSync(path.join(engineDir, "bin"), { recursive: true });
  fs.writeFileSync(path.join(engineDir, "PoE2", "Launch.lua"), "-- stub\n", "utf8");
  fs.writeFileSync(path.join(engineDir, "Data", "bridge", "bridge.lua"), "-- stub\n", "utf8");
  fs.writeFileSync(path.join(engineDir, "bin", "luajit"), "#!/bin/sh\n", "utf8");
}

describe("resolveEngineRoot isolated POB2_RUNTIME_DIR fallback and sandbox isolation", () => {
  it("falls back to env-derived platform default engine when POB2_RUNTIME_DIR has no engine (win32)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-eng-fb-win-"));
    try {
      const isolatedRt = path.join(tmp, "isolated-rt");
      const fakeLocalAppData = path.join(tmp, "LocalAppData");
      const defaultEngine = path.join(fakeLocalAppData, APP_DIR_NAME, "engine");
      fs.mkdirSync(isolatedRt, { recursive: true });
      createFakeWinEngine(defaultEngine);

      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: isolatedRt,
        LOCALAPPDATA: fakeLocalAppData,
      };
      const resolved = resolveEngineRoot(undefined, { env, platform: "win32" });
      assert.equal(path.resolve(resolved), path.resolve(defaultEngine));
      assert.equal(isValidEngineDir(resolved, { env, platform: "win32" }), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("falls back to env-derived XDG_DATA_HOME engine when POB2_RUNTIME_DIR has no engine (linux)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-eng-fb-posix-"));
    try {
      const isolatedRt = path.join(tmp, "isolated-rt");
      const fakeXdg = path.join(tmp, "xdg-share");
      const defaultEngine = path.join(fakeXdg, APP_DIR_NAME, "engine");
      fs.mkdirSync(isolatedRt, { recursive: true });
      createFakePosixEngine(defaultEngine);

      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: isolatedRt,
        XDG_DATA_HOME: fakeXdg,
      };
      const resolved = resolveEngineRoot(undefined, { env, platform: "linux" });
      assert.equal(path.resolve(resolved), path.resolve(defaultEngine));
      assert.equal(isValidEngineDir(resolved, { env, platform: "linux" }), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("stays isolated in an empty sandboxed home and never pierces host directories", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-eng-sandbox-"));
    try {
      const isolatedRt = path.join(tmp, "isolated-rt");
      const emptyHome = path.join(tmp, "empty-home");
      fs.mkdirSync(isolatedRt, { recursive: true });
      fs.mkdirSync(emptyHome, { recursive: true });

      const sandboxEnv: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: isolatedRt,
        HOME: emptyHome,
        USERPROFILE: emptyHome,
        LOCALAPPDATA: path.join(emptyHome, "AppData", "Local"),
        XDG_DATA_HOME: path.join(emptyHome, ".local", "share"),
      };
      const resolved = resolveEngineRoot(undefined, { env: sandboxEnv, platform: "win32" });
      assert.equal(path.resolve(resolved), path.resolve(path.join(isolatedRt, "engine")));
      assert.equal(isValidEngineDir(resolved, { env: sandboxEnv, platform: "win32" }), false);

      // Synthetic env with only POB2_RUNTIME_DIR must never fall back to os.homedir().
      const minimalEnv: NodeJS.ProcessEnv = { POB2_RUNTIME_DIR: isolatedRt };
      const minimalResolved = resolveEngineRoot(undefined, { env: minimalEnv, platform: "win32" });
      assert.equal(path.resolve(minimalResolved), path.resolve(path.join(isolatedRt, "engine")));
      assert.equal(
        isValidEngineDir(minimalResolved, { env: minimalEnv, platform: "win32" }),
        false,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps explicit POB2_ENGINE_DIR strictly authoritative without falling back", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-eng-explicit-"));
    try {
      const isolatedRt = path.join(tmp, "isolated-rt");
      const fakeLocalAppData = path.join(tmp, "LocalAppData");
      const defaultEngine = path.join(fakeLocalAppData, APP_DIR_NAME, "engine");
      const badExplicit = path.join(tmp, "does-not-exist-engine");
      fs.mkdirSync(isolatedRt, { recursive: true });
      createFakeWinEngine(defaultEngine);

      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: isolatedRt,
        POB2_ENGINE_DIR: badExplicit,
        LOCALAPPDATA: fakeLocalAppData,
      };
      const resolved = resolveEngineRoot(undefined, { env, platform: "win32" });
      assert.equal(path.resolve(resolved), path.resolve(badExplicit));
      assert.equal(isValidEngineDir(resolved, { env, platform: "win32" }), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("prefers a valid engine inside POB2_RUNTIME_DIR over the platform default engine", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-eng-prefer-rt-"));
    try {
      const isolatedRt = path.join(tmp, "isolated-rt");
      const rtEngine = path.join(isolatedRt, "engine");
      const fakeLocalAppData = path.join(tmp, "LocalAppData");
      const defaultEngine = path.join(fakeLocalAppData, APP_DIR_NAME, "engine");
      createFakeWinEngine(rtEngine);
      createFakeWinEngine(defaultEngine);

      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: isolatedRt,
        LOCALAPPDATA: fakeLocalAppData,
      };
      const resolved = resolveEngineRoot(undefined, { env, platform: "win32" });
      assert.equal(path.resolve(resolved), path.resolve(rtEngine));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("skips platform default engine fallback when fallbackToDefaultDataDir is false", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-eng-no-fb-"));
    try {
      const isolatedRt = path.join(tmp, "isolated-rt");
      const fakeLocalAppData = path.join(tmp, "LocalAppData");
      const defaultEngine = path.join(fakeLocalAppData, APP_DIR_NAME, "engine");
      fs.mkdirSync(isolatedRt, { recursive: true });
      createFakeWinEngine(defaultEngine);

      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: isolatedRt,
        LOCALAPPDATA: fakeLocalAppData,
      };
      const resolved = resolveEngineRoot(undefined, {
        env,
        platform: "win32",
        fallbackToDefaultDataDir: false,
      });
      assert.equal(path.resolve(resolved), path.resolve(path.join(isolatedRt, "engine")));
      assert.equal(isValidEngineDir(resolved, { env, platform: "win32" }), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
