// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { resolveDefaultSsotDataDir } from "../src/assets/emit_ssot.js";
import { writeGzipAtomic } from "../src/assets/gzip_io.js";
import {
  extractSoulCoreMetadataMap,
  loadExistingSoulCoreMetadata,
  SOUL_CORE_METADATA_PREFIX,
  syncSoulCoreMetadataToCatalog,
  verifySoulCoreMetadataCatalog,
} from "../src/assets/soul_cores_metadata.js";
import { readGzJsonFile } from "../src/assets/ssot_staging.js";
import { runDriftCli } from "../src/check_drift.js";
import { type RuneInstillCatalogDoc, RuneInstillCatalogDocSchema } from "../src/common/schemas.js";
import { parseModRunesLua } from "../src/lua/parsers.js";
import { runRegeneratePipeline } from "../src/pipeline_runner.js";
import { parseSyncSoulCoresArgs, runSyncSoulCoresCli } from "../src/sync_soul_cores.js";

function sha256File(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function makeSampleCatalog(runeNames: readonly string[]): RuneInstillCatalogDoc {
  return RuneInstillCatalogDocSchema.parse({
    version: "1.0.0",
    source: "PathOfBuilding-PoE2 (MIT) ModRunes.lua",
    runes: runeNames.map((name) => ({
      name,
      zh_cn: "",
      zh_tw: "",
      kind: "Rune",
      is_socket_bound: false,
      req_level: 1,
      slots: {
        weapon: {
          kind: "Rune",
          req_level: 1,
          is_socket_bound: false,
          stats: ["+10% Fire Resistance"],
          bonded: [],
        },
      },
    })),
    emotions: [],
    excluded_jewel_emotions: [],
    instills: [],
    gold_respec_prices: [15],
    spirit_supports: [],
  });
}

function makeTempAssetsFixture(runeNames: readonly string[]): {
  readonly rootDir: string;
  readonly assetsDir: string;
  readonly dataDir: string;
  readonly catalogPath: string;
  readonly manifestPath: string;
} {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-soul-cores-test-"));
  const assetsDir = path.join(rootDir, "assets");
  const dataDir = path.join(assetsDir, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const catalogPath = path.join(dataDir, "rune_instill_catalog.json.gz");
  writeGzipAtomic(catalogPath, makeSampleCatalog(runeNames));
  const manifestPath = path.join(assetsDir, "manifest.json");
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify({ schemaVersion: 1, counts: { lua: 0, data: 0, total: 0 }, files: [] }, null, 2)}\n`,
    "utf8",
  );
  return { rootDir, assetsDir, dataDir, catalogPath, manifestPath };
}

describe("SoulCores official RePoE2 metadata pipeline", () => {
  it("extracts SoulCores, folds diacritics against PoB2 ModRunes.lua, and filters DNT & prototype keys", () => {
    const modRunesLua = `
return {
\t["Desert Rune"] = { weapon = { type = "Rune", "Adds 1 to 5 Fire Damage" } },
\t["Courtesan Mannan's Rune of Cruelty"] = { weapon = { type = "Rune", "+10% Damage" } },
\t["Soul Core of Azcapa"] = { weapon = { type = "Soul Core", "+15 Spirit" } },
\t["Primate Idol"] = { weapon = { type = "Idol", "+10% Minion Damage" } },
\t["Idol of Ralakesh"] = { weapon = { type = "Idol", "+10% Crit" } },
\t["Legacy of Mjolner"] = { weapon = { type = "Rune", "+10% Lightning Damage" } },
}
`;
    const parsedRunes = parseModRunesLua(modRunesLua);
    const canonicalNames = new Set(parsedRunes.map((r) => r.name));
    assert.equal(canonicalNames.size, 6);

    const rawBaseItems = Object.create(null);
    rawBaseItems["Metadata/Items/Weapons/OneHandWeapons/OneHandSwords/OneHandSword1"] = {
      name: "Shortsword",
      release_state: "released",
    };
    rawBaseItems["Metadata/Items/SoulCores/TalismanSpecial7"] = {
      name: "Idol of Ralakesh",
      release_state: "released",
    };
    rawBaseItems["Metadata/Items/SoulCores/RuneFire"] = {
      name: "Desert Rune",
      release_state: "released",
    };
    rawBaseItems["Metadata/Items/SoulCores/RuneSpecial15"] = {
      name: "Courtesan Mannan's Rune of Cruelty",
      release_state: "released",
    };
    rawBaseItems["Metadata/Items/SoulCores/SoulCoreLight"] = {
      name: "Soul Core of Azcapa",
      release_state: "released",
    };
    rawBaseItems["Metadata/Items/SoulCores/TalismanMonkey"] = {
      name: "Primate Idol",
      release_state: "released",
    };
    rawBaseItems["Metadata/Items/SoulCores/RuneOlrothsLegacyMjölner"] = {
      name: "Legacy of Mjölner",
      release_state: "released",
    };
    rawBaseItems["Metadata/Items/SoulCores/RuneUnusedDnt"] = {
      name: "[DNT] Test Rune",
      release_state: "unreleased",
    };
    rawBaseItems["Metadata/Items/SoulCores/RuneUnknownFuture"] = {
      name: "Unlisted Future Rune",
      release_state: "released",
    };
    Object.defineProperty(rawBaseItems, "__proto__", {
      enumerable: true,
      value: { name: "Desert Rune" },
    });
    rawBaseItems.constructor = { name: "Desert Rune" };

    const res = extractSoulCoreMetadataMap(rawBaseItems, canonicalNames);
    assert.equal(res.totalExtracted, 6);
    assert.equal(res.missingRuneNames.length, 0);
    assert.equal(res.dntSkipped, 1);
    assert.equal(res.unmatchedMetadata.length, 1);
    assert.equal(res.canonicalizedDiacritics.length, 1);
    assert.deepEqual(res.canonicalizedDiacritics[0], {
      metadataId: "Metadata/Items/SoulCores/RuneOlrothsLegacyMjölner",
      rawName: "Legacy of Mjölner",
      canonicalName: "Legacy of Mjolner",
    });

    assert.equal(
      res.soulCoreMetadataToEn["Metadata/Items/SoulCores/RuneSpecial15"],
      "Courtesan Mannan's Rune of Cruelty",
    );
    assert.equal(
      res.soulCoreMetadataToEn["Metadata/Items/SoulCores/SoulCoreLight"],
      "Soul Core of Azcapa",
    );
    assert.equal(
      res.soulCoreMetadataToEn["Metadata/Items/SoulCores/TalismanMonkey"],
      "Primate Idol",
    );
    assert.equal(
      res.soulCoreMetadataToEn["Metadata/Items/SoulCores/TalismanSpecial7"],
      "Idol of Ralakesh",
    );
    assert.equal(
      res.soulCoreMetadataToEn["Metadata/Items/SoulCores/RuneOlrothsLegacyMjölner"],
      "Legacy of Mjolner",
    );

    // Keys must be deterministically sorted.
    const keys = Object.keys(res.soulCoreMetadataToEn);
    const sorted = [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    assert.deepEqual(keys, sorted);
  });

  it("writes deterministically (double-run SHA-256 identical), syncs manifest, and enforces budget", async () => {
    const runeNames = ["Desert Rune", "Soul Core of Azcapa", "Legacy of Mjolner"];
    const fixture = makeTempAssetsFixture(runeNames);
    const repoe2FixturePath = path.join(fixture.rootDir, "base_items.min.json");
    fs.writeFileSync(
      repoe2FixturePath,
      JSON.stringify({
        "Metadata/Items/SoulCores/SoulCoreLight": { name: "Soul Core of Azcapa" },
        "Metadata/Items/SoulCores/RuneFire": { name: "Desert Rune" },
        "Metadata/Items/SoulCores/RuneOlrothsLegacyMjölner": { name: "Legacy of Mjölner" },
      }),
      "utf8",
    );

    try {
      const beforeSha = sha256File(fixture.catalogPath);
      const dryReport = await syncSoulCoreMetadataToCatalog({
        assetsDataDir: fixture.dataDir,
        repoe2FilePath: repoe2FixturePath,
        write: false,
      });
      assert.equal(dryReport.wroteFiles, false);
      assert.equal(dryReport.afterCount, 3);
      assert.equal(sha256File(fixture.catalogPath), beforeSha);

      // Fail-closed budget guard
      await assert.rejects(
        () =>
          syncSoulCoreMetadataToCatalog({
            assetsDataDir: fixture.dataDir,
            repoe2FilePath: repoe2FixturePath,
            write: true,
            bundleBudgetBytes: 32,
          }),
        /BLOCK_FATAL/,
      );
      assert.equal(sha256File(fixture.catalogPath), beforeSha);

      // Run 1 write
      const run1 = await syncSoulCoreMetadataToCatalog({
        assetsDataDir: fixture.dataDir,
        repoe2FilePath: repoe2FixturePath,
        write: true,
      });
      assert.equal(run1.wroteFiles, true);
      assert.equal(run1.afterCount, 3);
      assert.ok(run1.writtenFiles.some((f) => f.endsWith("rune_instill_catalog.json.gz")));
      assert.ok(run1.writtenFiles.some((f) => f.endsWith("manifest.json")));
      const sha1 = sha256File(fixture.catalogPath);
      const manifest1 = fs.readFileSync(fixture.manifestPath, "utf8");

      // Run 2 write must be byte-identical (0 drift)
      const run2 = await syncSoulCoreMetadataToCatalog({
        assetsDataDir: fixture.dataDir,
        repoe2FilePath: repoe2FixturePath,
        write: true,
      });
      assert.equal(run2.beforeCount, 3);
      assert.equal(run2.afterCount, 3);
      assert.equal(sha256File(fixture.catalogPath), sha1);
      assert.equal(fs.readFileSync(fixture.manifestPath, "utf8"), manifest1);

      const saved = RuneInstillCatalogDocSchema.parse(readGzJsonFile(fixture.catalogPath));
      assert.equal(verifySoulCoreMetadataCatalog(saved).ok, true);
      assert.equal((saved.source.match(/RePoE2 base_items\.min\.json/g) ?? []).length, 1);

      // CLI arg parser & runner smoke
      const parsed = parseSyncSoulCoresArgs([
        "--repoe2-file",
        repoe2FixturePath,
        "--assets-dir",
        fixture.dataDir,
        "--dry-run",
        "--json",
      ]);
      assert.equal(parsed.write, false);
      assert.equal(parsed.json, true);
      assert.throws(() => parseSyncSoulCoresArgs(["--unknown-flag"]), /Unknown flag/);
      assert.equal(await runSyncSoulCoresCli(["--dry-run"]), 1);
      assert.equal(
        await runSyncSoulCoresCli([
          "--repoe2-file",
          repoe2FixturePath,
          "--assets-dir",
          fixture.dataDir,
          "--dry-run",
        ]),
        0,
      );
    } finally {
      fs.rmSync(fixture.rootDir, { recursive: true, force: true });
    }
  });

  it("shipped assets/data/rune_instill_catalog.json.gz has valid 100%-covered SoulCores SSOT map", () => {
    const dataDir = resolveDefaultSsotDataDir();
    const catalogPath = path.join(dataDir, "rune_instill_catalog.json.gz");
    const catalog = RuneInstillCatalogDocSchema.parse(readGzJsonFile(catalogPath));
    const check = verifySoulCoreMetadataCatalog(catalog);
    assert.deepEqual(check.violations, []);
    assert.equal(check.ok, true);
    assert.ok(check.entryCount >= 300, `Expected >= 300 SoulCore entries, got ${check.entryCount}`);
    assert.equal(check.entryCount, check.runeCount);

    const map = catalog.soul_core_metadata_to_en;
    assert.ok(map !== undefined);
    for (const key of Object.keys(map)) {
      assert.ok(key.startsWith(SOUL_CORE_METADATA_PREFIX), `Unexpected key prefix: ${key}`);
    }
    assert.equal(
      map["Metadata/Items/SoulCores/RuneSpecial15"],
      "Courtesan Mannan's Rune of Cruelty",
    );
    assert.equal(map["Metadata/Items/SoulCores/SoulCoreLight"], "Soul Core of Azcapa");
    assert.equal(map["Metadata/Items/SoulCores/TalismanMonkey"], "Primate Idol");
    assert.equal(map["Metadata/Items/SoulCores/TalismanSpecial7"], "Idol of Ralakesh");
    assert.equal(map["Metadata/Items/SoulCores/RuneOlrothsLegacyMjölner"], "Legacy of Mjolner");

    // 1. loadExistingSoulCoreMetadata + runRegeneratePipeline preserve soul_core_metadata_to_en
    const loadedExisting = loadExistingSoulCoreMetadata(dataDir);
    assert.ok(loadedExisting !== null && Object.keys(loadedExisting).length === check.entryCount);
    const metaDir = path.resolve(dataDir, "../../tools/data-pipeline/fixtures/trade2_meta");
    const regen = runRegeneratePipeline({ metaDir, profile: "trade-only" });
    assert.equal(regen.ok, true);
    assert.equal(
      Object.keys(regen.ssotArtifacts.runeInstillCatalog.soul_core_metadata_to_en ?? {}).length,
      check.entryCount,
    );

    // 2. check-drift --json includes soulCoreMetadata status
    const captured: string[] = [];
    const origLog = console.log;
    console.log = (...parts: unknown[]) => {
      captured.push(parts.map(String).join(" "));
    };
    try {
      assert.equal(runDriftCli(["--baseline", metaDir, "--json"]), 0);
    } finally {
      console.log = origLog;
    }
    const parsedDrift: unknown = JSON.parse(captured.join("\n"));
    assert.ok(
      typeof parsedDrift === "object" && parsedDrift !== null && "soulCoreMetadata" in parsedDrift,
      "Expected check-drift --json to include soulCoreMetadata",
    );
  });
});
