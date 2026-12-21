// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import {
  buildEngineLaunchSpec,
  buildWinCommandLine,
  isRunningAsSea,
  isValidEngineDir,
  locatePoe2Assets,
  quoteWinArg,
  resolvePinnedLuajitBinary,
  resolveRealExecPath,
  runLuaHostCli,
  toPosixPath,
} from "@pob4agents/lua-bridge";

describe("@pob4agents/lua-bridge", () => {
  it("locates real PoE2 SSOT lua/ and data/ directories in the monorepo", () => {
    const assets = locatePoe2Assets({ env: {} });
    assert.equal(assets.source, "repo-ssot");
    assert.equal(fs.existsSync(assets.headlessRunnerPath), true);
    assert.equal(fs.existsSync(assets.mechanicsFactsPath), true);
    assert.equal(fs.existsSync(assets.weightsPath), true);
    assert.match(toPosixPath(assets.assetsRoot), /poe2\/assets$/);
  });

  it("supports POB2_ASSETS_DIR override and fails cleanly on missing assets", () => {
    const real = locatePoe2Assets({ env: {} });
    const viaEnv = locatePoe2Assets({ env: { POB2_ASSETS_DIR: real.assetsRoot } });
    assert.equal(viaEnv.source, "env");
    assert.equal(viaEnv.headlessRunnerPath, real.headlessRunnerPath);

    const missingDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-missing-assets-"));
    try {
      assert.throws(
        () => locatePoe2Assets({ assetsDir: missingDir, env: {} }),
        (err: unknown) => {
          assert.ok(err instanceof AppError);
          assert.equal(err.code, "POE2-ASSET-NOT-FOUND");
          assert.match(err.hint ?? "", /assets\/ssot\//);
          assert.doesNotMatch(err.hint ?? "", /monorepo checkout/i);
          return true;
        },
      );
    } finally {
      fs.rmSync(missingDir, { recursive: true, force: true });
    }
  });

  it("ignores POB2_DATA_DIR and POB2_LUA_DIR (engine Data/ meaning) when locating assets", () => {
    const real = locatePoe2Assets({ env: {} });
    const engineData = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-engine-data-"));
    try {
      const assets = locatePoe2Assets({
        env: { POB2_DATA_DIR: engineData, POB2_LUA_DIR: engineData },
      });
      assert.equal(assets.source, real.source);
      assert.equal(assets.dataDir, real.dataDir);
      assert.equal(assets.luaDir, real.luaDir);
    } finally {
      fs.rmSync(engineData, { recursive: true, force: true });
    }
  });

  it("discovers packaged SEA assets/ssot/ alongside execPath (and sibling ../assets/ssot/) before monorepo walk", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-packaged-ssot-"));
    try {
      const seaBin = path.join(tmpRoot, "dist", "pob2.exe");
      const ssotDir = path.join(tmpRoot, "dist", "assets", "ssot");
      fs.mkdirSync(path.join(ssotDir, "lua"), { recursive: true });
      fs.mkdirSync(path.join(ssotDir, "data"), { recursive: true });
      fs.writeFileSync(path.join(ssotDir, "lua", "headless_runner.lua"), "-- mock\n", "utf8");
      fs.writeFileSync(path.join(ssotDir, "data", "mechanics_facts.json"), "[]", "utf8");
      fs.writeFileSync(path.join(ssotDir, "data", "modsview_weights.json.gz"), "", "utf8");

      const direct = locatePoe2Assets({ execPath: seaBin, env: {} });
      assert.equal(direct.source, "packaged-ssot");
      assert.equal(direct.assetsRoot, ssotDir);

      // Also resolves sibling ../assets/ssot/ when binary sits under bin/pob2.exe
      const nestedBin = path.join(tmpRoot, "dist", "bin", "pob2.exe");
      const sibling = locatePoe2Assets({ execPath: nestedBin, env: {} });
      assert.equal(sibling.source, "packaged-ssot");
      assert.equal(sibling.assetsRoot, ssotDir);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("quotes Windows CLI arguments according to CommandLineToArgvW rules", () => {
    assert.equal(quoteWinArg(""), '""');
    assert.equal(quoteWinArg("plain"), "plain");
    assert.equal(quoteWinArg("two words"), '"two words"');
    assert.equal(quoteWinArg('say "hi"'), '"say \\"hi\\""');
    assert.equal(quoteWinArg("dir\\path with space\\"), '"dir\\path with space\\\\"');
    assert.equal(buildWinCommandLine("pob2.exe", ["_lua-host", "a b"]), 'pob2.exe _lua-host "a b"');
  });

  it("returns usage exit code 2 when _lua-host is called without args", () => {
    assert.equal(runLuaHostCli([]), 2);
  });

  it("preserves AppError exitCode when _lua-host cannot find runner script or lua51.dll", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-lua-host-exit-"));
    try {
      const missingRunner = path.join(tmpRoot, "missing_runner.lua");
      assert.equal(runLuaHostCli([missingRunner, tmpRoot]), EXIT_CODES.ENGINE_UNAVAILABLE);

      const runner = path.join(tmpRoot, "runner.lua");
      fs.writeFileSync(runner, "return 0\n", "utf8");
      assert.equal(runLuaHostCli([runner, tmpRoot]), EXIT_CODES.ENGINE_UNAVAILABLE);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("discovers bundled POSIX SEA runtime/bin/luajit and wires LUA_CPATH", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-posix-sea-rt-"));
    try {
      const seaBin = path.join(tmpRoot, "sea", "pob2");
      const rtBinDir = path.join(tmpRoot, "sea", "runtime", "bin");
      const engDir = path.join(tmpRoot, "engine");
      fs.mkdirSync(rtBinDir, { recursive: true });
      fs.mkdirSync(path.join(engDir, "PoE2"), { recursive: true });
      fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });
      fs.writeFileSync(path.join(rtBinDir, "luajit"), "#!/bin/sh\n", "utf8");
      fs.writeFileSync(path.join(rtBinDir, "lua-utf8.so"), "so", "utf8");
      fs.writeFileSync(path.join(engDir, "PoE2", "Launch.lua"), "-- launch\n", "utf8");
      fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");

      const found = resolvePinnedLuajitBinary(engDir, {}, seaBin);
      assert.equal(found, path.join(rtBinDir, "luajit"));
      assert.equal(
        isValidEngineDir(engDir, { platform: "linux", env: {}, execPath: seaBin }),
        true,
      );

      const assets = locatePoe2Assets({ env: {} });
      const spec = buildEngineLaunchSpec({
        engineDir: engDir,
        runtimeDir: path.join(tmpRoot, "rt"),
        assetsDir: assets.assetsRoot,
        platform: "linux",
        env: {},
        execPath: seaBin,
      });
      assert.equal(spec.backend, "posix-pinned-luajit");
      assert.equal(spec.exe, path.join(rtBinDir, "luajit"));
      assert.equal(spec.env.LUA_CPATH, `${toPosixPath(rtBinDir)}/?.so;;`);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("dereferences symlinked/junctioned execPath when resolving sibling SEA assets and falls back cleanly if missing", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-symlink-exec-"));
    try {
      const realSeaDir = path.join(tmpRoot, "install", "bin");
      const ssotDir = path.join(realSeaDir, "assets", "ssot");
      const rtBinDir = path.join(realSeaDir, "runtime", "bin");
      fs.mkdirSync(path.join(ssotDir, "lua"), { recursive: true });
      fs.mkdirSync(path.join(ssotDir, "data"), { recursive: true });
      fs.mkdirSync(rtBinDir, { recursive: true });
      const realBin = path.join(realSeaDir, "pob2");
      fs.writeFileSync(realBin, "#!/bin/sh\n", "utf8");
      fs.writeFileSync(path.join(ssotDir, "lua", "headless_runner.lua"), "-- mock\n", "utf8");
      fs.writeFileSync(path.join(ssotDir, "data", "mechanics_facts.json"), "[]", "utf8");
      fs.writeFileSync(path.join(ssotDir, "data", "modsview_weights.json.gz"), "", "utf8");
      fs.writeFileSync(path.join(rtBinDir, "luajit"), "#!/bin/sh\n", "utf8");

      const canonicalRealBin = fs.realpathSync(realBin);
      const canonicalRealDir = path.dirname(canonicalRealBin);
      const expectedSsot = path.join(canonicalRealDir, "assets", "ssot");
      const expectedLuajit = path.join(canonicalRealDir, "runtime", "bin", "luajit");

      // Non-existent execPath falls back cleanly to path.resolve without throwing.
      const missingPath = path.join(tmpRoot, "does-not-exist", "pob2");
      assert.equal(resolveRealExecPath(missingPath), path.resolve(missingPath));

      // Directory symlink (POSIX) or NTFS junction (Windows, works without admin privilege).
      const linkDir = path.join(tmpRoot, "linked-dir");
      fs.symlinkSync(realSeaDir, linkDir, process.platform === "win32" ? "junction" : "dir");
      const viaLinkedDir = path.join(linkDir, "pob2");
      assert.equal(resolveRealExecPath(viaLinkedDir), canonicalRealBin);
      assert.equal(locatePoe2Assets({ execPath: viaLinkedDir, env: {} }).assetsRoot, expectedSsot);
      assert.equal(resolvePinnedLuajitBinary(undefined, {}, viaLinkedDir), expectedLuajit);

      // Direct file symlink (always supported on POSIX and Windows Developer Mode; tolerate EPERM/EACCES).
      const fileLinkDir = path.join(tmpRoot, "usr-local-bin");
      fs.mkdirSync(fileLinkDir, { recursive: true });
      const fileLinkBin = path.join(fileLinkDir, "pob2");
      let fileSymlinkCreated = false;
      try {
        fs.symlinkSync(realBin, fileLinkBin, "file");
        fileSymlinkCreated = true;
      } catch (err: unknown) {
        const code =
          typeof err === "object" && err !== null && "code" in err && typeof err.code === "string"
            ? err.code
            : "";
        if (code !== "EPERM" && code !== "EACCES") {
          throw err;
        }
      }
      if (fileSymlinkCreated) {
        assert.equal(resolveRealExecPath(fileLinkBin), canonicalRealBin);
        assert.equal(locatePoe2Assets({ execPath: fileLinkBin, env: {} }).assetsRoot, expectedSsot);
        assert.equal(resolvePinnedLuajitBinary(undefined, {}, fileLinkBin), expectedLuajit);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("tells a SEA from node by node:sea alone, whatever the node binary is called", (t) => {
    assert.equal(isRunningAsSea(), false);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-sea-detect-"));
    try {
      // Debian once shipped node as `nodejs`; the old name check took such a run for the SEA.
      const renamed = path.join(dir, process.platform === "win32" ? "nodejs.exe" : "nodejs");
      try {
        fs.linkSync(process.execPath, renamed);
      } catch {
        t.skip("cannot hard-link the node binary into the temp dir");
        return;
      }
      const entry = import.meta.resolve("@pob4agents/lua-bridge");
      const script = `import { isRunningAsSea } from ${JSON.stringify(entry)}; process.stdout.write(String(isRunningAsSea()));`;
      const run = spawnSync(renamed, ["--input-type=module", "-e", script], {
        encoding: "utf8",
        timeout: 30_000,
      });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "false");
    } finally {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // Windows may refuse to delete a link to the node.exe this process runs from; a stale
        // temp dir is harmless and must not fail the test.
      }
    }
  });
});
