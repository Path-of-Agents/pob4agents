// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { buildCxPriceBook } from "@pob4agents/importers";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import {
  cxToCraftPriceBook,
  loadCraftEngineFromDir,
  loadCraftJackpotWhitelistFromFile,
  loadRelicPoolFromFile,
  loadRuneInstillCatalogFromDir,
  loadTrade2MetaBundleFromDir,
  loadWaystoneBricksFromFile,
  resolveDefaultLeagueFromMetaDir,
} from "../src/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DATA_DIR = locatePoe2Assets({ startDir: THIS_DIR }).dataDir;
const TRADE2_META_DIR = path.join(ASSETS_DATA_DIR, "trade2_meta");
const WAYSTONE_BRICKS_PATH = path.join(ASSETS_DATA_DIR, "waystone_bricks.json");
// The sample relic pool is a parity fixture only: no loader looks it up, so the test names it.
const RELIC_POOL_FIXTURE = path.join(
  path.dirname(locatePoe2Assets({ startDir: THIS_DIR }).assetsRoot),
  "tools",
  "golden-parity",
  "fixtures",
  "workloads",
  "relic_pool_45.json",
);

describe("SSOT static data loaders", () => {
  it("finds the waystone bricks and the Trade2 snapshot in the located asset data directory", () => {
    assert.ok(fs.existsSync(WAYSTONE_BRICKS_PATH));
    for (const realm of ["intl", "tw", "cn"]) {
      for (const kind of ["leagues", "items", "stats"]) {
        assert.ok(fs.existsSync(path.join(TRADE2_META_DIR, `${realm}_${kind}.json`)));
      }
    }
    // A missing brick table names the path it looked at, and the hint says where the default copy
    // sits relative to whichever assets directory is in use, not beside the executable.
    const missingBricks = path.join(ASSETS_DATA_DIR, "no_such_bricks.json");
    assert.throws(
      () => loadWaystoneBricksFromFile(missingBricks),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-ASSET-NOT-FOUND" &&
        err.message.includes(missingBricks) &&
        (err.hint ?? "").includes("'data/waystone_bricks.json' in its assets directory") &&
        !(err.hint ?? "").includes("alongside pob2"),
    );
  });

  it("loadCraftEngineFromDir loads and caches real SSOT crafting data and fails on missing dir", () => {
    const engineA = loadCraftEngineFromDir(ASSETS_DATA_DIR);
    const engineB = loadCraftEngineFromDir(ASSETS_DATA_DIR);
    assert.strictEqual(engineA, engineB);
    assert.ok(engineA.store.measuredSlugs.size > 0);

    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-craft-missing-"));
    try {
      assert.throws(
        () => loadCraftEngineFromDir(emptyDir),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-ASSET-NOT-FOUND" &&
          err.exitCode === EXIT_CODES.ENGINE_UNAVAILABLE,
      );
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it("loadCraftJackpotWhitelistFromFile validates real whitelist, caches when requested, and distinguishes missing kinds", () => {
    const wlPath = path.join(ASSETS_DATA_DIR, "craft_jackpot_whitelist.json");
    const docA = loadCraftJackpotWhitelistFromFile(wlPath, { useCache: true });
    const docB = loadCraftJackpotWhitelistFromFile(wlPath, { useCache: true });
    assert.strictEqual(docA, docB);
    assert.ok(docA.patch.length > 0);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wl-err-"));
    try {
      const missingPath = path.join(tmpDir, "missing.json");
      assert.throws(
        () => loadCraftJackpotWhitelistFromFile(missingPath, { missingKind: "asset" }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-ASSET-NOT-FOUND" &&
          err.exitCode === EXIT_CODES.ENGINE_UNAVAILABLE,
      );
      assert.throws(
        () => loadCraftJackpotWhitelistFromFile(missingPath, { missingKind: "custom" }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.exitCode === EXIT_CODES.INVALID_ARGS,
      );

      const badJsonPath = path.join(tmpDir, "broken.json");
      fs.writeFileSync(badJsonPath, "{not-valid-json", "utf8");
      assert.throws(
        () => loadCraftJackpotWhitelistFromFile(badJsonPath),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("loadRuneInstillCatalogFromDir loads and caches real catalog and fails when absent", () => {
    const catA = loadRuneInstillCatalogFromDir(ASSETS_DATA_DIR);
    const catB = loadRuneInstillCatalogFromDir(ASSETS_DATA_DIR);
    assert.strictEqual(catA, catB);
    assert.ok(catA.runes.length > 0);
    assert.ok(catA.instills.length > 0);

    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rune-missing-"));
    try {
      assert.throws(
        () => loadRuneInstillCatalogFromDir(emptyDir),
        (err: unknown) => err instanceof AppError && err.code === "POE2-ASSET-NOT-FOUND",
      );
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it("loadTrade2MetaBundleFromDir and resolveDefaultLeagueFromMetaDir resolve tri-realm fixtures", () => {
    const intl = loadTrade2MetaBundleFromDir(TRADE2_META_DIR, "intl");
    const cn = loadTrade2MetaBundleFromDir(TRADE2_META_DIR, "cn");
    assert.equal(intl.targetMeta.realm, "intl");
    assert.equal(cn.targetMeta.realm, "cn");
    assert.ok(intl.targetMeta.league.length > 0);

    assert.equal(
      resolveDefaultLeagueFromMetaDir(TRADE2_META_DIR, "intl", "Custom League"),
      "Custom League",
    );
    assert.equal(resolveDefaultLeagueFromMetaDir(TRADE2_META_DIR, "intl"), intl.targetMeta.league);
    assert.equal(resolveDefaultLeagueFromMetaDir(undefined, "intl"), "Standard");

    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-meta-missing-"));
    try {
      assert.equal(resolveDefaultLeagueFromMetaDir(emptyDir, "intl"), "Standard");
      assert.throws(
        () => loadTrade2MetaBundleFromDir(emptyDir, "intl"),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-ASSET-NOT-FOUND" &&
          err.message.includes("intl_leagues.json"),
      );
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it("loadWaystoneBricksFromFile and loadRelicPoolFromFile parse real fixtures and throw when missing", () => {
    const bricksDoc = loadWaystoneBricksFromFile(WAYSTONE_BRICKS_PATH);
    assert.ok(bricksDoc.bricks.length >= 16);

    const relicDoc = loadRelicPoolFromFile(RELIC_POOL_FIXTURE);
    assert.ok(relicDoc.relics.length > 0);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-fixture-missing-"));
    try {
      assert.throws(
        () => loadWaystoneBricksFromFile(path.join(tmpDir, "missing.json")),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-ASSET-NOT-FOUND" &&
          err.exitCode === EXIT_CODES.ENGINE_UNAVAILABLE,
      );
      // A pool is never bundled: a missing one is the caller's error, code and exit alike.
      assert.throws(
        () => loadRelicPoolFromFile(path.join(tmpDir, "missing.json")),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.exitCode === EXIT_CODES.INVALID_ARGS,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("cxToCraftPriceBook converts offline baseline and live CxPriceBook into craft PriceBook", () => {
    const offlineCx = buildCxPriceBook([], { league: "Standard" });
    const offlinePb = cxToCraftPriceBook(offlineCx, ["Omen of Whittling"]);
    assert.equal(offlinePb.sourceSummary, "offline_baseline");
    assert.equal(offlinePb.excludedKeys.has("omen_of_whittling"), true);

    const liveCx = buildCxPriceBook([], {
      league: "Dawn of the Hunt",
      secondaryFeeds: [
        {
          source: "poe.ninja",
          pricesEx: { divine_orb: 120, chaos_orb: 4 },
          volumesDiv: { divine_orb: 500, chaos_orb: 200 },
        },
      ],
    });
    const livePb = cxToCraftPriceBook(liveCx);
    assert.notEqual(livePb.sourceSummary, "offline_baseline");
    assert.equal(livePb.divineRateEx, 120);
    assert.equal(livePb.pricesByKey.get("chaos_orb"), 4);
  });
});
