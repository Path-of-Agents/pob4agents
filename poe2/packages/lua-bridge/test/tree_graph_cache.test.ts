// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import v8 from "node:v8";
import zlib from "node:zlib";
import {
  clearTreeGraphMemoryCache,
  loadParsedBundledOrEngineTree,
  resolveTreeGraphCachePath,
} from "@pob4agents/lua-bridge";

describe("@pob4agents/lua-bridge tree_1_0 version-keyed v8.serialize graph cache", () => {
  it("cold-parses, writes version-keyed cache, and hot-loads bit-level equivalent graph", () => {
    const tmpRt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-v8-cache-"));
    try {
      clearTreeGraphMemoryCache();
      const cold = loadParsedBundledOrEngineTree({
        preferBundled: true,
        runtimeDir: tmpRt,
        cliVersion: "0.2.22",
      });
      assert.ok(cold !== null);
      assert.equal(cold.cacheStatus, "disk_written");
      assert.ok(cold.bundle.nodes.length > 5_000);
      assert.ok(cold.bundle.graph.validNodeIds.size > 5_000);
      assert.equal(
        cold.cachePath,
        resolveTreeGraphCachePath("1_0", cold.bundle.sha256Prefix, {
          runtimeDir: tmpRt,
          cliVersion: "0.2.22",
        }),
      );
      assert.ok(fs.existsSync(cold.cachePath));
      assert.match(
        path.basename(cold.cachePath),
        /^tree_1_0\.0\.2\.22\.v8-[A-Za-z0-9._-]+\.[0-9a-f]{12}\.v8$/,
      );

      // In-process memory hit.
      const mem = loadParsedBundledOrEngineTree({
        preferBundled: true,
        runtimeDir: tmpRt,
        cliVersion: "0.2.22",
      });
      assert.ok(mem !== null);
      assert.equal(mem.cacheStatus, "memory");

      // Clear memory cache -> hot disk hit with bit-level structural equality.
      clearTreeGraphMemoryCache();
      const hot = loadParsedBundledOrEngineTree({
        preferBundled: true,
        runtimeDir: tmpRt,
        cliVersion: "0.2.22",
      });
      assert.ok(hot !== null);
      assert.equal(hot.cacheStatus, "disk_hit");
      assert.deepEqual(hot.bundle, cold.bundle);
    } finally {
      clearTreeGraphMemoryCache();
      fs.rmSync(tmpRt, { recursive: true, force: true });
    }
  });

  it("recovers silently from corrupt or incompatible cache files and atomically overwrites them", () => {
    const tmpRt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-v8-corrupt-"));
    try {
      clearTreeGraphMemoryCache();
      const baseline = loadParsedBundledOrEngineTree({
        preferBundled: true,
        runtimeDir: tmpRt,
        cliVersion: "0.2.22",
      });
      assert.ok(baseline !== null);

      // 1. Raw garbage bytes
      fs.writeFileSync(baseline.cachePath, Buffer.from("not-a-valid-v8-buffer!!", "utf8"));
      clearTreeGraphMemoryCache();
      const recoveredGarbage = loadParsedBundledOrEngineTree({
        preferBundled: true,
        runtimeDir: tmpRt,
        cliVersion: "0.2.22",
      });
      assert.ok(recoveredGarbage !== null);
      assert.equal(recoveredGarbage.cacheStatus, "disk_written");
      assert.deepEqual(recoveredGarbage.bundle, baseline.bundle);

      // 2. Valid v8 serialization but wrong schemaVersion
      fs.writeFileSync(
        baseline.cachePath,
        v8.serialize({ schemaVersion: 999, treeVersion: "1_0", nodes: [] }),
      );
      clearTreeGraphMemoryCache();
      const recoveredSchema = loadParsedBundledOrEngineTree({
        preferBundled: true,
        runtimeDir: tmpRt,
        cliVersion: "0.2.22",
      });
      assert.ok(recoveredSchema !== null);
      assert.equal(recoveredSchema.cacheStatus, "disk_written");
      assert.deepEqual(recoveredSchema.bundle, baseline.bundle);

      // Subsequent load hits the freshly overwritten valid cache.
      clearTreeGraphMemoryCache();
      const hotAfterRecovery = loadParsedBundledOrEngineTree({
        preferBundled: true,
        runtimeDir: tmpRt,
        cliVersion: "0.2.22",
      });
      assert.ok(hotAfterRecovery !== null);
      assert.equal(hotAfterRecovery.cacheStatus, "disk_hit");
    } finally {
      clearTreeGraphMemoryCache();
      fs.rmSync(tmpRt, { recursive: true, force: true });
    }
  });

  it("invalidates automatically on CLI version, V8 version, or source SHA changes", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-v8-inval-"));
    const rt = path.join(tmpRoot, "rt");
    const customData = path.join(tmpRoot, "data");
    fs.mkdirSync(customData, { recursive: true });
    try {
      clearTreeGraphMemoryCache();
      const v1 = loadParsedBundledOrEngineTree({
        preferBundled: true,
        runtimeDir: rt,
        cliVersion: "0.2.22",
        v8Version: "14.6.0",
      });
      assert.ok(v1 !== null);
      assert.equal(v1.cacheStatus, "disk_written");

      // Different CLI version -> distinct cache file written.
      clearTreeGraphMemoryCache();
      const v2 = loadParsedBundledOrEngineTree({
        preferBundled: true,
        runtimeDir: rt,
        cliVersion: "0.2.23",
        v8Version: "14.6.0",
      });
      assert.ok(v2 !== null);
      assert.equal(v2.cacheStatus, "disk_written");
      assert.notEqual(v2.cachePath, v1.cachePath);

      // Different V8 version -> distinct cache file written.
      clearTreeGraphMemoryCache();
      const v3 = loadParsedBundledOrEngineTree({
        preferBundled: true,
        runtimeDir: rt,
        cliVersion: "0.2.22",
        v8Version: "15.0.0",
      });
      assert.ok(v3 !== null);
      assert.equal(v3.cacheStatus, "disk_written");
      assert.notEqual(v3.cachePath, v1.cachePath);

      // Modified source bytes -> different sha256Prefix -> new cache entry.
      const syntheticLua = [
        "return {",
        '  classes = { [1] = { name = "Witch", integerId = 1, ascendancies = {} } },',
        "  jewelSlots = { [1] = 100 },",
        "  groups = { [1] = { x = 10, y = 20 } },",
        "  constants = { orbitRadii = { 0, 82 }, skillsPerOrbit = { 1, 6 } },",
        "  nodes = {",
        '    [1] = { name = "Witch Start", classesStart = { "Witch" }, group = 1, orbit = 0, orbitIndex = 0, connections = { { id = 100, orbit = 0 } }, stats = {} },',
        '    [100] = { name = "Jewel Socket", isJewelSocket = true, group = 1, orbit = 1, orbitIndex = 0, connections = {}, stats = {} },',
        "  },",
        "}",
      ].join("\n");
      const gzPath = path.join(customData, "tree_1_0.lua.gz");
      fs.writeFileSync(gzPath, zlib.gzipSync(Buffer.from(syntheticLua, "utf8")));
      clearTreeGraphMemoryCache();
      const s1 = loadParsedBundledOrEngineTree({
        preferBundled: true,
        dataDir: customData,
        runtimeDir: rt,
        cliVersion: "0.2.22",
      });
      assert.ok(s1 !== null);
      assert.equal(s1.cacheStatus, "disk_written");

      fs.writeFileSync(gzPath, zlib.gzipSync(Buffer.from(`${syntheticLua}\n-- updated\n`, "utf8")));
      clearTreeGraphMemoryCache();
      const s2 = loadParsedBundledOrEngineTree({
        preferBundled: true,
        dataDir: customData,
        runtimeDir: rt,
        cliVersion: "0.2.22",
      });
      assert.ok(s2 !== null);
      assert.equal(s2.cacheStatus, "disk_written");
      assert.notEqual(s2.bundle.sha256Prefix, s1.bundle.sha256Prefix);
      assert.notEqual(s2.cachePath, s1.cachePath);
    } finally {
      clearTreeGraphMemoryCache();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("degrades gracefully to pure in-memory parsing when cache directory is unwritable", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-v8-ro-"));
    const blockingFile = path.join(tmpDir, "unwritable-cache-path");
    fs.writeFileSync(blockingFile, "cannot-create-subdir-here", "utf8");
    try {
      clearTreeGraphMemoryCache();
      const res = loadParsedBundledOrEngineTree({
        preferBundled: true,
        cacheDir: blockingFile,
      });
      assert.ok(res !== null);
      assert.equal(res.cacheStatus, "disk_unwritable");
      assert.ok(res.bundle.nodes.length > 5_000);
      assert.ok(res.bundle.graph.validNodeIds.size > 5_000);
    } finally {
      clearTreeGraphMemoryCache();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("re-parses native tree.lua on equal-length mtime-preserving replacement without clearing memory cache", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-v8-eqlen-"));
    const rt = path.join(tmpRoot, "rt");
    const treeDir = path.join(tmpRoot, "engine", "PoE2", "TreeData", "1_0");
    fs.mkdirSync(treeDir, { recursive: true });
    const treeLuaPath = path.join(treeDir, "tree.lua");

    const buildSyntheticTree = (notableName: string): string =>
      [
        "return {",
        '  classes = { [1] = { name = "Witch", integerId = 1, ascendancies = {} } },',
        "  jewelSlots = { [1] = 100 },",
        "  groups = { [1] = { x = 10, y = 20 } },",
        "  constants = { orbitRadii = { 0, 82 }, skillsPerOrbit = { 1, 6 } },",
        "  nodes = {",
        '    [1] = { name = "Witch Start", classesStart = { "Witch" }, group = 1, orbit = 0, orbitIndex = 0, connections = { { id = 200, orbit = 0 } }, stats = {} },',
        `    [200] = { name = "${notableName}", isNotable = true, group = 1, orbit = 1, orbitIndex = 0, connections = {}, stats = { "+10 to Intelligence" } },`,
        "  },",
        "}",
      ].join("\n");

    const firstSource = buildSyntheticTree("AlphaNode");
    const secondSource = buildSyntheticTree("BravoNode");
    assert.equal(Buffer.byteLength(secondSource, "utf8"), Buffer.byteLength(firstSource, "utf8"));

    try {
      clearTreeGraphMemoryCache();
      const fixedTime = new Date(1_700_000_000_000);
      fs.writeFileSync(treeLuaPath, firstSource, "utf8");
      fs.utimesSync(treeLuaPath, fixedTime, fixedTime);
      const origStat = fs.statSync(treeLuaPath);

      const firstLoad = loadParsedBundledOrEngineTree({
        engineDir: path.join(tmpRoot, "engine"),
        preferBundled: false,
        runtimeDir: rt,
        cliVersion: "0.2.22",
      });
      assert.ok(firstLoad !== null);
      assert.equal(firstLoad.bundle.source, "engine_tree_lua");
      assert.equal(firstLoad.cacheStatus, "disk_written");
      assert.equal(firstLoad.bundle.nodes.find((n) => n.id === 200)?.name, "AlphaNode");

      // Overwrite with identical byte length and restore exact atime/mtime without clearing memory cache.
      fs.writeFileSync(treeLuaPath, secondSource, "utf8");
      fs.utimesSync(treeLuaPath, fixedTime, fixedTime);
      const replacedStat = fs.statSync(treeLuaPath);
      assert.equal(replacedStat.size, origStat.size);
      assert.equal(replacedStat.mtimeMs, origStat.mtimeMs);

      const secondLoad = loadParsedBundledOrEngineTree({
        engineDir: path.join(tmpRoot, "engine"),
        preferBundled: false,
        runtimeDir: rt,
        cliVersion: "0.2.22",
      });
      assert.ok(secondLoad !== null);
      assert.equal(secondLoad.cacheStatus, "disk_written");
      assert.notEqual(secondLoad.bundle.sha256Prefix, firstLoad.bundle.sha256Prefix);
      assert.equal(secondLoad.bundle.nodes.find((n) => n.id === 200)?.name, "BravoNode");

      // Subsequent unchanged read hits memory cache with updated node.
      const thirdLoad = loadParsedBundledOrEngineTree({
        engineDir: path.join(tmpRoot, "engine"),
        preferBundled: false,
        runtimeDir: rt,
        cliVersion: "0.2.22",
      });
      assert.ok(thirdLoad !== null);
      assert.equal(thirdLoad.cacheStatus, "memory");
      assert.equal(thirdLoad.bundle.nodes.find((n) => n.id === 200)?.name, "BravoNode");
    } finally {
      clearTreeGraphMemoryCache();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("honors explicit caller runtimeDir even when process env sets POB2_RUNTIME_DIR and POB2_CACHE_DIR", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-v8-env-iso-"));
    const dirA = path.join(tmpRoot, "ambient-A");
    const dirB = path.join(tmpRoot, "caller-B");
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });

    const prevRuntime = process.env.POB2_RUNTIME_DIR;
    const prevCache = process.env.POB2_CACHE_DIR;
    process.env.POB2_RUNTIME_DIR = dirA;
    process.env.POB2_CACHE_DIR = path.join(dirA, "env-cache");

    try {
      clearTreeGraphMemoryCache();
      const loaded = loadParsedBundledOrEngineTree({
        preferBundled: true,
        runtimeDir: dirB,
        cliVersion: "0.2.22",
      });
      assert.ok(loaded !== null);
      assert.equal(loaded.cacheStatus, "disk_written");
      assert.ok(loaded.cachePath.startsWith(path.join(dirB, "cache")));
      assert.deepEqual(fs.readdirSync(dirA), []);
    } finally {
      clearTreeGraphMemoryCache();
      if (prevRuntime === undefined) {
        delete process.env.POB2_RUNTIME_DIR;
      } else {
        process.env.POB2_RUNTIME_DIR = prevRuntime;
      }
      if (prevCache === undefined) {
        delete process.env.POB2_CACHE_DIR;
      } else {
        process.env.POB2_CACHE_DIR = prevCache;
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
