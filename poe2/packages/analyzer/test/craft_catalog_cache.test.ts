// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import v8 from "node:v8";
import {
  CRAFT_CATALOG_CACHE_SCHEMA_VERSION,
  clearCraftCatalogMemoryCache,
  loadCraftCatalogFromDirWithCache,
  resolveCraftCatalogCachePath,
} from "../src/craft_catalog_cache.js";
import { loadCraftEngineFromDir } from "../src/ssot_loaders.js";

const ASSET_FILES = [
  "modsview_weights.json.gz",
  "weights_overrides.json",
  "poe2_en_bases.json.gz",
  "poe2_craft_l10n.json.gz",
  "wegame_cn_stat_patch.json.gz",
] as const;

function findRealDataDir(): string {
  let cur = path.resolve(import.meta.dirname);
  for (let i = 0; i < 8; i += 1) {
    const cand = path.join(cur, "assets", "data", "modsview_weights.json.gz");
    if (fs.existsSync(cand)) {
      return path.dirname(cand);
    }
    const next = path.dirname(cur);
    if (next === cur) break;
    cur = next;
  }
  throw new Error("Could not locate poe2/assets/data directory for test.");
}

function copyAssetsToTempDir(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const name of ASSET_FILES) {
    const src = path.join(srcDir, name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(dstDir, name));
    }
  }
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearCraftCatalogMemoryCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  }
});

describe("@pob4agents/analyzer precompiled craft_catalog cache", () => {
  it("writes atomically on cold miss, hits disk cache on restart, and preserves exact parity", () => {
    const dataDir = findRealDataDir();
    const cacheDir = makeTempDir("pob2-craft-cache-");

    const cold = loadCraftCatalogFromDirWithCache(dataDir, { cacheDir });
    assert.equal(cold.cacheStatus, "disk_written");
    assert.ok(fs.existsSync(cold.cachePath));
    // No leftover atomic temp staging files
    const entries = fs.readdirSync(cacheDir);
    assert.equal(
      entries.filter((f) => f.includes(".tmp")).length,
      0,
      "atomicWriteFile must leave zero temp files",
    );

    // Second call in same process hits memory cache
    const mem = loadCraftCatalogFromDirWithCache(dataDir, { cacheDir });
    assert.equal(mem.cacheStatus, "memory");
    assert.equal(mem.engine, cold.engine);

    // Clear memory cache to simulate cold process restart -> must hit disk cache
    clearCraftCatalogMemoryCache();
    const warm = loadCraftCatalogFromDirWithCache(dataDir, { cacheDir });
    assert.equal(warm.cacheStatus, "disk_hit");
    assert.equal(warm.cachePath, cold.cachePath);
    assert.equal(warm.assetsSha256, cold.assetsSha256);

    // Exact functional parity between cold-compiled and disk-hydrated stores
    assert.equal(warm.engine.patch, cold.engine.patch);
    assert.deepEqual(
      warm.engine.resolveBase("Attuned Wand"),
      cold.engine.resolveBase("Attuned Wand"),
    );
    assert.deepEqual(warm.engine.resolveBase("调谐法杖"), cold.engine.resolveBase("调谐法杖"));
    assert.equal(
      warm.store.l10n.lookupTermCn("Exalted Orb"),
      cold.store.l10n.lookupTermCn("Exalted Orb"),
    );
    assert.deepEqual(
      warm.store.l10n.translateZhStatLine("物理伤害提高 120%"),
      cold.store.l10n.translateZhStatLine("物理伤害提高 120%"),
    );
    assert.equal(
      warm.engine.getModTiers("Wands", "normal").length,
      cold.engine.getModTiers("Wands", "normal").length,
    );
    assert.equal(
      warm.engine.listLevers(undefined, true).length,
      cold.engine.listLevers(undefined, true).length,
    );
  });

  it("invalidates cache via SHA-256 when source asset bytes change", () => {
    const srcDataDir = findRealDataDir();
    const tempAssets = makeTempDir("pob2-craft-assets-");
    const cacheDir = makeTempDir("pob2-craft-sha-");
    copyAssetsToTempDir(srcDataDir, tempAssets);

    const first = loadCraftCatalogFromDirWithCache(tempAssets, { cacheDir });
    assert.equal(first.cacheStatus, "disk_written");

    // Mutate weights_overrides.json by changing a default value
    const ovPath = path.join(tempAssets, "weights_overrides.json");
    const ovRaw: unknown = JSON.parse(fs.readFileSync(ovPath, "utf8"));
    assert.ok(typeof ovRaw === "object" && ovRaw !== null);
    const updated = {
      ...ovRaw,
      defaults: {
        desecrated_unomen_weight: 2777,
        unmeasured_normal_pool_weight: 1000,
      },
    };
    fs.writeFileSync(ovPath, JSON.stringify(updated, null, 2), "utf8");

    const second = loadCraftCatalogFromDirWithCache(tempAssets, { cacheDir });
    assert.notEqual(second.assetsSha256, first.assetsSha256);
    assert.notEqual(second.cachePath, first.cachePath);
    assert.equal(second.cacheStatus, "disk_written");
    assert.equal(second.catalog.overrides.defaults.desecrated_unomen_weight, 2777);
  });

  it("invalidates on cliVersion/v8Version change and degrades cleanly on schema mismatch or corrupt cache", () => {
    const dataDir = findRealDataDir();
    const cacheDir = makeTempDir("pob2-craft-corrupt-");

    const base = loadCraftCatalogFromDirWithCache(dataDir, {
      cacheDir,
      cliVersion: "1.0.0",
      v8Version: "13.0.0",
    });
    assert.equal(base.cacheStatus, "disk_written");

    // Version bump produces distinct cache path -> fresh write, not stale hit
    const bumpedPath = resolveCraftCatalogCachePath(base.assetsSha256, {
      cacheDir,
      cliVersion: "1.0.1",
      v8Version: "13.0.0",
    });
    assert.notEqual(bumpedPath, base.cachePath);

    // 1. Corrupt garbage bytes at cache path -> silent fallback & rewrite
    clearCraftCatalogMemoryCache();
    fs.writeFileSync(base.cachePath, Buffer.from("not-valid-v8-payload-at-all"));
    const afterGarbage = loadCraftCatalogFromDirWithCache(dataDir, {
      cacheDir,
      cliVersion: "1.0.0",
      v8Version: "13.0.0",
    });
    assert.equal(afterGarbage.cacheStatus, "disk_written");
    assert.ok(afterGarbage.engine.getModTiers("Wands", "normal").length > 0);

    // 2. Truncated cache file -> silent fallback
    clearCraftCatalogMemoryCache();
    const fullBytes = fs.readFileSync(base.cachePath);
    fs.writeFileSync(base.cachePath, fullBytes.subarray(0, 32));
    const afterTrunc = loadCraftCatalogFromDirWithCache(dataDir, {
      cacheDir,
      cliVersion: "1.0.0",
      v8Version: "13.0.0",
    });
    assert.equal(afterTrunc.cacheStatus, "disk_written");

    // 3. Valid v8 envelope with bumped schemaVersion -> rejected & recompiled
    clearCraftCatalogMemoryCache();
    fs.writeFileSync(
      base.cachePath,
      v8.serialize({
        schemaVersion: CRAFT_CATALOG_CACHE_SCHEMA_VERSION + 99,
        cliVersion: "1.0.0",
        v8Version: "13.0.0",
        assetsSha256: base.assetsSha256,
        catalog: {},
        precompiled: {},
      }),
    );
    const afterSchemaMismatch = loadCraftCatalogFromDirWithCache(dataDir, {
      cacheDir,
      cliVersion: "1.0.0",
      v8Version: "13.0.0",
    });
    assert.equal(afterSchemaMismatch.cacheStatus, "disk_written");

    // 4. Valid envelope + matching versions/SHA but malformed snapshot entry (corrupt 2nd lever & bad statPatToEn)
    //    must be rejected by deep runtime validator and fall back cleanly to fresh compile.
    const validSnap = afterSchemaMismatch.store.toPrecompiledSnapshot();
    clearCraftCatalogMemoryCache();
    fs.writeFileSync(
      base.cachePath,
      v8.serialize({
        schemaVersion: CRAFT_CATALOG_CACHE_SCHEMA_VERSION,
        cliVersion: "1.0.0",
        v8Version: "13.0.0",
        assetsSha256: base.assetsSha256,
        catalog: afterSchemaMismatch.catalog,
        precompiled: {
          ...validSnap,
          levers: [validSnap.levers[0], { leverId: 42, name: null }],
        },
      }),
    );
    const afterBadLever = loadCraftCatalogFromDirWithCache(dataDir, {
      cacheDir,
      cliVersion: "1.0.0",
      v8Version: "13.0.0",
    });
    assert.equal(afterBadLever.cacheStatus, "disk_written");
    assert.ok(afterBadLever.engine.listLevers(undefined, true).length > 10);

    clearCraftCatalogMemoryCache();
    fs.writeFileSync(
      base.cachePath,
      v8.serialize({
        schemaVersion: CRAFT_CATALOG_CACHE_SCHEMA_VERSION,
        cliVersion: "1.0.0",
        v8Version: "13.0.0",
        assetsSha256: base.assetsSha256,
        catalog: afterSchemaMismatch.catalog,
        precompiled: {
          ...validSnap,
          l10n: {
            ...validSnap.l10n,
            statPatToEn: new Map<unknown, unknown>([["bad", { enTmpl: 123, mode: "bogus" }]]),
          },
        },
      }),
    );
    const afterBadStatPat = loadCraftCatalogFromDirWithCache(dataDir, {
      cacheDir,
      cliVersion: "1.0.0",
      v8Version: "13.0.0",
    });
    assert.equal(afterBadStatPat.cacheStatus, "disk_written");
    assert.equal(
      afterBadStatPat.store.l10n.translateZhStatLine("物理伤害提高 120%").translated,
      true,
    );
  });

  it("falls back silently when cache directory is unwritable and isolates cached structures from mutation", () => {
    const dataDir = findRealDataDir();
    const sandbox = makeTempDir("pob2-craft-ro-");
    // Place a regular file where cacheDir points so mkdirSync/write fails on all OSes (incl. Windows)
    const blockerFile = path.join(sandbox, "not-a-directory");
    fs.writeFileSync(blockerFile, "readonly-blocker", "utf8");
    const unwritableCacheDir = path.join(blockerFile, "nested-cache");

    const res = loadCraftCatalogFromDirWithCache(dataDir, { cacheDir: unwritableCacheDir });
    assert.equal(res.cacheStatus, "disk_unwritable");
    assert.ok(res.engine.getModTiers("Wands", "normal").length > 0);

    // Verify loadCraftEngineFromDir forwards options cleanly and never mutates cached arrays
    const cacheDir = path.join(sandbox, "writable-cache");
    const eng1 = loadCraftEngineFromDir(dataDir, { cacheDir });
    const tiers1 = eng1.getModTiers("Wands", "normal");
    const origLen = tiers1.length;
    tiers1.length = 0; // caller mutates returned array
    const levers1 = eng1.listLevers(undefined, true);
    const origLeversLen = levers1.length;
    levers1.length = 0;

    // Raw store.getModsForSlug, store.levers, and compiled pool index mods must all be frozen
    assert.equal(Object.isFrozen(eng1.store.getModsForSlug("Wands")), true);
    assert.equal(Object.isFrozen(eng1.store.levers), true);
    assert.equal(Object.isFrozen(eng1.getCompiledPoolIndex("Wands", "normal").mods), true);

    // Default (no-options) loadCraftEngineFromDir cache clears on clearCraftCatalogMemoryCache()
    const defaultEng1 = loadCraftEngineFromDir(dataDir);
    assert.equal(loadCraftEngineFromDir(dataDir), defaultEng1);
    clearCraftCatalogMemoryCache();
    const defaultEng2 = loadCraftEngineFromDir(dataDir);
    assert.notEqual(defaultEng2, defaultEng1);

    clearCraftCatalogMemoryCache();
    const eng2 = loadCraftEngineFromDir(dataDir, { cacheDir });
    assert.equal(eng2.getModTiers("Wands", "normal").length, origLen);
    assert.equal(eng2.listLevers(undefined, true).length, origLeversLen);
  });
});
