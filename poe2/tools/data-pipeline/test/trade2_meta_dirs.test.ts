// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { syncAssetsManifestForDataSubdir } from "../src/assets/assets_manifest.js";
import { resolveDefaultSsotDataDir } from "../src/assets/emit_ssot.js";
import { computeTotalDataDirBytes, listBudgetedDataFiles } from "../src/assets/ssot_staging.js";
import {
  resolveDefaultTrade2DriftDir,
  resolveDefaultTrade2MetaDir,
  resolveTrade2DriftDirFor,
} from "../src/assets/trade2_meta_dirs.js";
import {
  TOTAL_BUNDLE_BUDGET_BYTES,
  TRADE2_META_DATA_SUBDIR,
  TRADE2_META_SNAPSHOT_FILES,
} from "../src/guards.js";
import { writeCnTrade2MetaFixtures } from "../src/trade2/cn_refresh_io.js";
import { loadSnapshotBundles } from "../src/trade2/fingerprint.js";
import { isRecord, TRADE2_ENDPOINTS, TRADE2_REALMS } from "../src/types.js";

function listJsonFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name)
    .sort();
}

function totalFileBytes(dir: string): number {
  return fs
    .readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .reduce((sum, entry) => sum + fs.statSync(path.join(entry.parentPath, entry.name)).size, 0);
}

describe("Trade2 default metadata and drift directories", () => {
  const expectedFiles = TRADE2_REALMS.flatMap((realm) =>
    TRADE2_ENDPOINTS.map((endpoint) => `${realm}_${endpoint}.json`),
  ).sort();

  it("resolves the nine baseline snapshots and the nine drifted ones", () => {
    assert.deepEqual(listJsonFiles(resolveDefaultTrade2MetaDir()), expectedFiles);
    assert.deepEqual(listJsonFiles(resolveDefaultTrade2DriftDir()), expectedFiles);
    // The budget exempts exactly the files the pipeline fetches, no more.
    assert.deepEqual([...TRADE2_META_SNAPSHOT_FILES].sort(), expectedFiles);
  });

  it("pairs the default snapshots with the drift fixture and keeps a custom directory self-contained", () => {
    const defaultMeta = resolveDefaultTrade2MetaDir();
    assert.equal(resolveTrade2DriftDirFor(defaultMeta), resolveDefaultTrade2DriftDir());
    assert.equal(
      resolveTrade2DriftDirFor(path.join(defaultMeta, ".")),
      resolveDefaultTrade2DriftDir(),
    );

    const custom = path.join(os.tmpdir(), "pob2-custom-trade2-meta");
    assert.equal(resolveTrade2DriftDirFor(custom), path.join(custom, "drifted_1_0"));
  });

  it("writes the drifted CN copy into the drift directory it is given, never beside the snapshots", () => {
    const bundles = loadSnapshotBundles(resolveDefaultTrade2MetaDir());
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-trade2-drift-dir-"));
    try {
      const metaDir = path.join(tmpRoot, "meta");
      const driftDir = path.join(tmpRoot, "elsewhere", "drift");
      const written = writeCnTrade2MetaFixtures(metaDir, driftDir, {
        intlLeagues: bundles.intl.leagues,
        cnLeagues: bundles.cn.leagues,
        intlStatic: { result: [] },
        cnStatic: { result: [] },
        intlItems: bundles.intl.items,
        cnItems: bundles.cn.items,
        intlStats: bundles.intl.stats,
        cnStats: bundles.cn.stats,
      });

      const cnFiles = ["cn_items.json", "cn_leagues.json", "cn_stats.json"];
      assert.deepEqual(listJsonFiles(metaDir), cnFiles);
      assert.deepEqual(listJsonFiles(driftDir), cnFiles);
      assert.equal(fs.existsSync(path.join(metaDir, "drifted_1_0")), false);
      assert.deepEqual(
        [...written].sort(),
        [
          ...cnFiles.map((name) => path.join(metaDir, name)),
          ...cnFiles.map((name) => path.join(driftDir, name)),
        ].sort(),
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("budgets every file under a data directory except the nine snapshots, extra files beside them included", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-data-budget-rule-"));
    try {
      const dataDir = path.join(tmpRoot, "data");
      const writeBytes = (relPath: string, bytes: number): void => {
        const target = path.join(dataDir, ...relPath.split("/"));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.alloc(bytes, 0x41));
      };
      writeBytes("bundle.json.gz", 100);
      for (const name of TRADE2_META_SNAPSHOT_FILES) {
        writeBytes(`${TRADE2_META_DATA_SUBDIR}/${name}`, 1_000);
      }
      // Anything else in the snapshot directory is counted, so it is no way around the budget.
      writeBytes(`${TRADE2_META_DATA_SUBDIR}/extra.json`, 20);
      writeBytes(`${TRADE2_META_DATA_SUBDIR}/drifted_1_0/intl_stats.json`, 3);
      // So are a subdirectory nobody exempted and a snapshot name anywhere else.
      writeBytes("future/extra.json", 10);
      writeBytes(`future/${TRADE2_META_DATA_SUBDIR}/intl_stats.json`, 1);

      assert.deepEqual(
        listBudgetedDataFiles(dataDir)
          .map((file) => file.relPath)
          .sort(),
        [
          "bundle.json.gz",
          "future/extra.json",
          `future/${TRADE2_META_DATA_SUBDIR}/intl_stats.json`,
          `${TRADE2_META_DATA_SUBDIR}/drifted_1_0/intl_stats.json`,
          `${TRADE2_META_DATA_SUBDIR}/extra.json`,
        ],
      );
      assert.equal(computeTotalDataDirBytes(dataDir, new Map()), 134);
      // A staged replacement counts at its new size and a staged new file is added; a staged
      // snapshot stays outside the budget like the one on disk.
      assert.equal(
        computeTotalDataDirBytes(
          dataDir,
          new Map([
            ["bundle.json.gz", 40],
            ["new.json.gz", 5],
            [`${TRADE2_META_DATA_SUBDIR}/extra.json`, 2],
            [`${TRADE2_META_DATA_SUBDIR}/cn_stats.json`, 9_000],
          ]),
        ),
        61,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("keeps the baseline snapshots inside the asset data directory and outside its budget", () => {
    const dataDir = resolveDefaultSsotDataDir();
    const metaDir = resolveDefaultTrade2MetaDir();
    assert.equal(metaDir, path.join(dataDir, TRADE2_META_DATA_SUBDIR));

    const budgeted = computeTotalDataDirBytes(dataDir, new Map());
    // The snapshots are the only files under assets/data that the budget leaves out.
    assert.equal(budgeted + totalFileBytes(metaDir), totalFileBytes(dataDir));
    assert.ok(budgeted <= TOTAL_BUNDLE_BUDGET_BYTES, `${budgeted} B is over the data budget`);
  });

  it("re-indexes the manifest after a snapshot write, and only for a directory inside assets/data", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-trade2-manifest-"));
    try {
      const assetsDir = path.join(tmpRoot, "assets");
      const metaDir = path.join(assetsDir, "data", "trade2_meta");
      fs.mkdirSync(metaDir, { recursive: true });
      fs.writeFileSync(path.join(assetsDir, "manifest.json"), '{"files":[]}\n', "utf8");
      fs.writeFileSync(path.join(metaDir, "cn_stats.json"), '{"result":[]}\n', "utf8");

      const synced = syncAssetsManifestForDataSubdir(metaDir);
      assert.equal(synced?.manifestPath, path.join(assetsDir, "manifest.json"));
      const manifest: unknown = JSON.parse(
        fs.readFileSync(path.join(assetsDir, "manifest.json"), "utf8"),
      );
      const files = isRecord(manifest) && Array.isArray(manifest.files) ? manifest.files : [];
      assert.deepEqual(
        files.map((entry: unknown) => (isRecord(entry) ? entry.file : undefined)),
        ["data/trade2_meta/cn_stats.json"],
      );

      // A caller's own output directory has no manifest to keep current.
      const scratch = path.join(tmpRoot, "scratch", "trade2_meta");
      fs.mkdirSync(scratch, { recursive: true });
      assert.equal(syncAssetsManifestForDataSubdir(scratch), null);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
