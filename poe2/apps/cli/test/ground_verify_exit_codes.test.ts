// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

function parseJsonRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  assert.ok(isRecord(parsed), `expected JSON object, got: ${text.slice(0, 200)}`);
  return parsed;
}

function createLocalEngineDir(baseDir: string, armourRatio = 10): string {
  const poe2Dir = path.join(baseDir, "PoE2");
  fs.mkdirSync(path.join(poe2Dir, "Modules"), { recursive: true });
  fs.mkdirSync(path.join(poe2Dir, "Data", "Bases"), { recursive: true });
  fs.mkdirSync(path.join(poe2Dir, "Data", "Skills"), { recursive: true });
  fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_5"), { recursive: true });
  fs.writeFileSync(
    path.join(poe2Dir, "manifest.xml"),
    `<PoBVersion><Version number="0.5.5" branch="master"/></PoBVersion>\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(poe2Dir, "Modules", "Data.lua"),
    [
      "data.misc = {",
      `  ArmourRatio = ${armourRatio},`,
      "  AccuracyPerDexBase = 6,",
      "  AccuracyFalloffStart = 20,",
      "  AccuracyFalloffEnd = 90,",
      "}",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(poe2Dir, "Data", "Misc.lua"),
    [
      "data.misc = {",
      "  BasePercentDamageDeflected = 40,",
      "  base_critical_hit_damage_bonus = 100,",
      '  ["object_inherent_base_maximum_block_%_from_ot"] = 50,',
      "  can_evade_spells = 1,",
      "  DefaultMaxEvadeChancePercent = 95,",
      "  BaseShieldRegenCooldownTimeMs = 4000,",
      "  BasePoisonDuration = 2,",
      "  BaseIgniteDuration = 4,",
      "  BaseShockDuration = 8,",
      "  PlayerAilmentThresholdLifeFactor = 0.5,",
      "  CullingStrikeNormalThreshold = 35,",
      "  CullingStrikeUniqueThreshold = 5,",
      "  EffectiveMaxDamageForLeech = 40000,",
      "  dodge_roll_sprint_minimum_time_ms = 100,",
      "  AtlasPassiveRespecCost = 5000,",
      "  max_endurance_charges = 3,",
      "  max_frenzy_charges = 3,",
      "  max_power_charges = 3,",
      "}",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(poe2Dir, "Data", "Gems.lua"),
    "return { ['Support'] = { lineage = true } }\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(poe2Dir, "Data", "Skills", "sup_int.lua"),
    [
      "return {",
      "  gemFamily = 'Test',",
      "  -- cross-version 0.5.5+ invariants present in real PoB2 Data/Skills/sup_int.lua",
      '  dealNoCold = \'flag("DealNoCold", { type = "Condition", var = "FreezeConsumed", neg = true })\',',
      "  edDrawback = '\"active_skill_never_freeze_shock_ignite\"',",
      "  embitter = 'flag(\"DamageGainIsOnlyCold\")',",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(poe2Dir, "Data", "QuestRewards.lua"),
    "return { '+30 to Spirit' }\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(poe2Dir, "Data", "Bases", "charm.lua"),
    "return { ['Thawing Charm'] = { type = 'Charm' } }\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(poe2Dir, "Data", "Bases", "talisman.lua"),
    "return { ['Ashbark Talisman'] = { type = 'Talisman' } }\n",
    "utf8",
  );
  fs.writeFileSync(path.join(poe2Dir, "Data", "VerisiumCrafts.lua"), "return {}\n", "utf8");
  fs.writeFileSync(
    path.join(poe2Dir, "TreeData", "0_5", "tree.lua"),
    'return { classes = { { name = "Witch", integerId = 1 }, { name = "Ranger", integerId = 2 }, { name = "Warrior", integerId = 6 }, { name = "Sorceress", integerId = 7 }, { name = "Huntress", integerId = 8 }, { name = "Mercenary", integerId = 9 }, { name = "Monk", integerId = 10 }, { name = "Druid", integerId = 11 } } }\n',
    "utf8",
  );
  return baseDir;
}

describe("@pob4agents/pob2-cli ground --verify exit codes and --strict mode", () => {
  it("exits 0 by default when needs_review=0 even with unprobed cards, and exits 1 with --strict", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-verify-"));
    try {
      const runtimeDir = path.join(tmpDir, "rt");
      fs.mkdirSync(runtimeDir, { recursive: true });
      const engineDir = createLocalEngineDir(path.join(tmpDir, "eng-valid"), 10);
      const env: NodeJS.ProcessEnv = {
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_ENGINE_DIR: engineDir,
      };

      // 1. Installed engine, no running daemon/build: verified > 0, needs_review = 0, unprobed > 0 -> exit 0
      const defaultJson = await captureCli(["ground", "--verify", "--json"], { runtimeDir, env });
      assert.equal(defaultJson.code, 0, defaultJson.stdout + defaultJson.stderr);
      const defaultObj = parseJsonRecord(defaultJson.stdout);
      assert.equal(defaultObj.ok, true);
      assert.equal(defaultObj.strict, false);
      assert.equal(defaultObj.needsReviewCount, 0);
      assert.ok(Number(defaultObj.verifiedCount) > 0);
      assert.ok(Number(defaultObj.unprobedCount) > 0);

      // Human-readable output reports unprobed count honestly without pretending they were verified.
      const defaultMd = await captureCli(["ground", "--verify"], { runtimeDir, env });
      assert.equal(defaultMd.code, 0, defaultMd.stdout + defaultMd.stderr);
      assert.match(defaultMd.stdout, /verified=\d+ \| needs_review=0 \| unprobed=\d+/);
      assert.match(defaultMd.stdout, /Unprobed Notice.*not probed.*not counted as verified/i);

      // 2. Same state with --strict -> exit 1 with structured POE2-DRIFT-CIRCUIT-BREAKER & ok=false
      const strictJson = await captureCli(["ground", "--verify", "--strict", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(strictJson.code, 1, strictJson.stdout + strictJson.stderr);
      const strictObj = parseJsonRecord(strictJson.stdout);
      assert.equal(strictObj.ok, false);
      assert.equal(strictObj.code, "POE2-DRIFT-CIRCUIT-BREAKER");
      assert.equal(strictObj.errorKind, "DriftCircuitBreaker");
      assert.equal(strictObj.failureReason, "strict_unprobed");
      assert.equal(strictObj.strict, true);
      assert.equal(strictObj.needsReviewCount, 0);
      assert.ok(Number(strictObj.unprobedCount) > 0);

      // 3. Offline without any engine dir (all unprobed, needs_review = 0) -> default exit 0, --strict exit 1
      const emptyEngine = path.join(tmpDir, "eng-missing");
      const offlineDefault = await captureCli(
        ["ground", "--verify", "--engine-dir", emptyEngine, "--json"],
        { runtimeDir, env },
      );
      assert.equal(offlineDefault.code, 0, offlineDefault.stdout + offlineDefault.stderr);
      assert.equal(parseJsonRecord(offlineDefault.stdout).needsReviewCount, 0);
      assert.ok(Number(parseJsonRecord(offlineDefault.stdout).unprobedCount) > 0);

      const offlineStrict = await captureCli(
        ["ground", "--verify", "--strict", "--engine-dir", emptyEngine, "--json"],
        { runtimeDir, env },
      );
      assert.equal(offlineStrict.code, 1, offlineStrict.stdout + offlineStrict.stderr);
      const offlineStrictObj = parseJsonRecord(offlineStrict.stdout);
      assert.equal(offlineStrictObj.ok, false);
      assert.equal(offlineStrictObj.code, "POE2-DRIFT-CIRCUIT-BREAKER");
      assert.equal(offlineStrictObj.failureReason, "strict_unprobed");
      assert.ok(Number(offlineStrictObj.unprobedCount) > 0);

      // 4. Scoped query where all matched cards are verified (unprobed = 0, needs_review = 0) -> --strict exits 0
      const scopedStrict = await captureCli(
        ["ground", "armour", "--verify", "--strict", "--limit", "1", "--json"],
        { runtimeDir, env },
      );
      assert.equal(scopedStrict.code, 0, scopedStrict.stdout + scopedStrict.stderr);
      const scopedObj = parseJsonRecord(scopedStrict.stdout);
      assert.equal(scopedObj.ok, true);
      assert.equal(scopedObj.code, undefined);
      assert.equal(scopedObj.needsReviewCount, 0);
      assert.equal(scopedObj.unprobedCount, 0);
      assert.equal(scopedObj.verifiedCount, 1);

      // 5. Drifted constant (needs_review > 0) -> default mode STILL exits 1 with structured drift code
      const driftedEngine = createLocalEngineDir(path.join(tmpDir, "eng-drifted"), 12);
      const driftedDefault = await captureCli(
        ["ground", "armour", "--verify", "--engine-dir", driftedEngine, "--json"],
        { runtimeDir, env },
      );
      assert.equal(driftedDefault.code, 1, driftedDefault.stdout + driftedDefault.stderr);
      const driftedObj = parseJsonRecord(driftedDefault.stdout);
      assert.equal(driftedObj.ok, false);
      assert.equal(driftedObj.code, "POE2-DRIFT-CIRCUIT-BREAKER");
      assert.equal(driftedObj.failureReason, "drift_detected");
      assert.ok(Number(driftedObj.needsReviewCount) >= 1);

      // 6. --strict without --verify is rejected as POE2-INVALID-ARGS
      const badStrict = await captureCli(["ground", "armour", "--strict", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(badStrict.code, 1);
      const errEnv = CliErrorEnvelopeSchema.parse(JSON.parse(badStrict.stdout));
      assert.equal(errEnv.code, "POE2-INVALID-ARGS");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("verifies transitional 0.5.5 engine with active 1.0 tree overlay in CLI --verify --strict", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-overlay-cli-"));
    try {
      const runtimeDir = path.join(tmpDir, "rt");
      const cacheDir = path.join(tmpDir, "cache");
      fs.mkdirSync(runtimeDir, { recursive: true });
      const engineDir = createLocalEngineDir(path.join(tmpDir, "eng-overlay"), 10);
      fs.mkdirSync(path.join(engineDir, "PoE2", "Classes"), { recursive: true });
      fs.writeFileSync(
        path.join(engineDir, "PoE2", "Classes", "PassiveTree.lua"),
        "-- mock\n",
        "utf8",
      );
      const env: NodeJS.ProcessEnv = {
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_CACHE_DIR: cacheDir,
        POB2_ENGINE_DIR: engineDir,
      };

      const classesRes = await captureCli(
        ["ground", "playable classes", "--verify", "--strict", "--limit", "1", "--json"],
        { runtimeDir, env },
      );
      assert.equal(classesRes.code, 0, classesRes.stdout + classesRes.stderr);
      const classesObj = parseJsonRecord(classesRes.stdout);
      assert.equal(classesObj.ok, true);
      assert.equal(classesObj.activeEnginePatch, "1.0");
      assert.equal(classesObj.nativeEngineDataPatch, "0.5");
      assert.equal(classesObj.verifiedCount, 1);
      assert.equal(classesObj.needsReviewCount, 0);

      const igniteRes = await captureCli(
        ["ground", "ignite", "--verify", "--strict", "--limit", "1", "--json"],
        { runtimeDir, env },
      );
      assert.equal(igniteRes.code, 0, igniteRes.stdout + igniteRes.stderr);
      const igniteObj = parseJsonRecord(igniteRes.stdout);
      assert.equal(igniteObj.ok, true);
      assert.equal(igniteObj.activeEnginePatch, "1.0");
      assert.equal(igniteObj.nativeEngineDataPatch, "0.5");
      assert.equal(igniteObj.verifiedCount, 1);
      assert.equal(igniteObj.needsReviewCount, 0);

      // Full non-strict verify exits 0 with 0 false needs_review and discloses both patches in Markdown
      const fullOverlayJson = await captureCli(["ground", "--verify", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(fullOverlayJson.code, 0, fullOverlayJson.stdout + fullOverlayJson.stderr);
      const fullOverlayObj = parseJsonRecord(fullOverlayJson.stdout);
      assert.equal(fullOverlayObj.ok, true);
      assert.equal(fullOverlayObj.activeEnginePatch, "1.0");
      assert.equal(fullOverlayObj.nativeEngineDataPatch, "0.5");
      assert.equal(fullOverlayObj.needsReviewCount, 0);

      const fullOverlayMd = await captureCli(["ground", "--verify"], { runtimeDir, env });
      assert.equal(fullOverlayMd.code, 0, fullOverlayMd.stdout + fullOverlayMd.stderr);
      assert.ok(
        fullOverlayMd.stdout.includes("enginePatch=`1.0`, nativeDataPatch=`0.5`"),
        `Expected dual-patch header, got: ${fullOverlayMd.stdout.split(/\r?\n/)[0]}`,
      );

      // Explicit --patch 1.0 override forces BaseIgniteDuration == 5 and surfaces drift
      const forcedIgnite = await captureCli(
        ["ground", "ignite", "--verify", "--patch", "1.0", "--limit", "1", "--json"],
        { runtimeDir, env },
      );
      assert.equal(forcedIgnite.code, 1, forcedIgnite.stdout + forcedIgnite.stderr);
      const forcedObj = parseJsonRecord(forcedIgnite.stdout);
      assert.equal(forcedObj.ok, false);
      assert.equal(forcedObj.needsReviewCount, 1);

      // Explicit --patch 0.5.5 reverse override over active 1.0 overlay flags 10 vs 8 with playable/raw detail
      const forcedClasses055 = await captureCli(
        ["ground", "playable classes", "--verify", "--patch", "0.5.5", "--limit", "1", "--json"],
        { runtimeDir, env },
      );
      assert.equal(forcedClasses055.code, 1, forcedClasses055.stdout + forcedClasses055.stderr);
      const forcedClassesObj = parseJsonRecord(forcedClasses055.stdout);
      assert.equal(forcedClassesObj.ok, false);
      assert.equal(forcedClassesObj.needsReviewCount, 1);
      assert.ok(forcedClasses055.stdout.includes("10 playable / 12 raw in tree.lua"));

      // Disabling the 1.0 overlay on a real-layout engine reverts to 0.5 and 8 playable classes
      const disabledEnv: NodeJS.ProcessEnv = {
        ...env,
        POB2_DISABLE_TREE_1_0_OVERLAY: "1",
      };
      const disabledClasses = await captureCli(
        ["ground", "playable classes", "--verify", "--strict", "--limit", "1", "--json"],
        { runtimeDir, env: disabledEnv },
      );
      assert.equal(disabledClasses.code, 0, disabledClasses.stdout + disabledClasses.stderr);
      const disabledObj = parseJsonRecord(disabledClasses.stdout);
      assert.equal(disabledObj.activeEnginePatch, "0.5");
      assert.equal(disabledObj.nativeEngineDataPatch, "0.5");
      assert.equal(disabledObj.verifiedCount, 1);
      assert.equal(disabledObj.needsReviewCount, 0);

      const disabledMd = await captureCli(["ground", "--verify"], {
        runtimeDir,
        env: disabledEnv,
      });
      assert.equal(disabledMd.code, 0, disabledMd.stdout + disabledMd.stderr);
      assert.ok(disabledMd.stdout.includes("enginePatch=`0.5`"));
      assert.equal(disabledMd.stdout.includes("nativeDataPatch="), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
