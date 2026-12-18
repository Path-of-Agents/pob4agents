// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  resolveDefaultTrade2DriftDir,
  resolveDefaultTrade2MetaDir,
  resolveTrade2DriftDirFor,
} from "../src/assets/trade2_meta_dirs.js";
import { writeCnTrade2MetaFixtures } from "../src/trade2/cn_refresh_io.js";
import { loadSnapshotBundles } from "../src/trade2/fingerprint.js";
import { TRADE2_ENDPOINTS, TRADE2_REALMS } from "../src/types.js";

function listJsonFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name)
    .sort();
}

describe("Trade2 default metadata and drift directories", () => {
  const expectedFiles = TRADE2_REALMS.flatMap((realm) =>
    TRADE2_ENDPOINTS.map((endpoint) => `${realm}_${endpoint}.json`),
  ).sort();

  it("resolves the nine baseline snapshots and the nine drifted ones", () => {
    assert.deepEqual(listJsonFiles(resolveDefaultTrade2MetaDir()), expectedFiles);
    assert.deepEqual(listJsonFiles(resolveDefaultTrade2DriftDir()), expectedFiles);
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
});
