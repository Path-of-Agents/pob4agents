// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { isTruthyEnv } from "@pob4agents/core";
import { getFactCardProbeAssertions, getGround10RiskMeta } from "@pob4agents/game-data";
import {
  createEngineDirFactProbeRunner,
  detectInstalledEnginePatch,
  GameDataStore,
  groundBatchQuery,
  groundQuery,
  verifyGroundFactCards,
} from "@pob4agents/game-store";
import {
  findTreeLua,
  isValidEngineDir,
  locatePoe2Assets,
  resolveGameDir,
} from "@pob4agents/lua-bridge";
import { detectNativeEngineDataPatch, resolveCardRiskPatch } from "../src/ground_verify.js";

function readBundledTree10Lua(): { readonly assetsRoot: string; readonly treeLua: string } {
  const assets = locatePoe2Assets();
  const gzPath = path.join(assets.dataDir, "tree_1_0.lua.gz");
  const treeLua = zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf8");
  return { assetsRoot: assets.assetsRoot, treeLua };
}

function createLegacy055WaystoneStore(tmpRoot: string, assetsRoot: string): GameDataStore {
  const dataDir = path.join(tmpRoot, "legacy-055-data");
  fs.mkdirSync(dataDir, { recursive: true });
  const raw: unknown = JSON.parse(
    fs.readFileSync(path.join(assetsRoot, "data", "mechanics_facts.json"), "utf8"),
  );
  assert.ok(Array.isArray(raw));
  const patched = raw.map((entry: unknown) => {
    if (
      typeof entry === "object" &&
      entry !== null &&
      "slug" in entry &&
      entry.slug === "waystone_revives_portal_scaling"
    ) {
      return { ...entry, patch_verified: "0.5.5" };
    }
    return entry;
  });
  fs.writeFileSync(path.join(dataDir, "mechanics_facts.json"), JSON.stringify(patched), "utf8");
  return new GameDataStore({ assetsDir: assetsRoot, dataDir });
}

function makeAscendancyTreeLua(count: number): string {
  const entries = Array.from(
    { length: count },
    (_, i) =>
      `[${i + 1}] = { name = "Class${i + 1}", integerId = ${i + 1}, ascendancies = { [1] = { id = "Asc${i + 1}", internalId = "Class${i + 1}1", name = "Asc${i + 1}" } } }`,
  ).join(",\n");
  return `return {\n  classes = {\n${entries}\n  },\n}\n`;
}

function makeMinimalMockTreeLua(count: number): string {
  const entries = Array.from(
    { length: count },
    (_, i) => `[${i + 1}] = { name = "Class${i + 1}", integerId = ${i + 1} }`,
  ).join(",\n");
  return `return {\n  classes = {\n${entries}\n  },\n}\n`;
}

function resolveLiveEngineDir(): string {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  const candidates = [
    process.env.POB2_ENGINE_DIR,
    process.env.POB2_ROOT,
    localAppData ? path.join(localAppData, "pob4agents2", "engine") : undefined,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

describe("@pob4agents/game-store ground --verify 1.0 playable-class and transitional probes", () => {
  it("counts playable classes with ascendancies across real 1.0 tree (10/12), 0.5 tree (8), and minimal mocks", async () => {
    const { treeLua: realTree10 } = readBundledTree10Lua();
    const classAssertion = getFactCardProbeAssertions("classes_released_vs_1_0_upcoming")[0];
    assert.ok(classAssertion !== undefined);
    const store = new GameDataStore();
    const card = store
      .getFactCardIndex()
      .cards.find((c) => c.slug === "classes_released_vs_1_0_upcoming");
    assert.ok(card !== undefined);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-playable-classes-"));
    try {
      // 1. Real GGG 1.0 tree (12 entries: Marauder/Templar have empty ascendancies={}) -> 10 playable
      const eng10 = path.join(tmp, "eng-1_0");
      fs.mkdirSync(path.join(eng10, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(path.join(eng10, "PoE2", "TreeData", "1_0", "tree.lua"), realTree10, "utf8");
      const out10 = await createEngineDirFactProbeRunner(eng10)(classAssertion, card);
      assert.equal(out10.passed, true, out10.detail);
      assert.equal(out10.actual, 10);

      // 2. 0.5 tree with 8 playable classes (plus an empty-ascendancy placeholder) -> 8 playable
      const eng05 = path.join(tmp, "eng-0_5");
      fs.mkdirSync(path.join(eng05, "PoE2", "TreeData", "0_5"), { recursive: true });
      const tree05WithPlaceholder = [
        "return {",
        "  classes = {",
        '    [1] = { name = "Marauder", integerId = 0, ascendancies = {} },',
        ...Array.from(
          { length: 8 },
          (_, i) =>
            `    [${i + 2}] = { name = "Class${i + 1}", integerId = ${i + 1}, ascendancies = { [1] = { name = "Asc${i + 1}" } } },`,
        ),
        "  },",
        "}",
      ].join("\n");
      fs.writeFileSync(
        path.join(eng05, "PoE2", "TreeData", "0_5", "tree.lua"),
        tree05WithPlaceholder,
        "utf8",
      );
      const out05 = await createEngineDirFactProbeRunner(eng05)(classAssertion, card);
      assert.equal(out05.passed, true, out05.detail);
      assert.equal(out05.actual, 8);

      // 3. Minimal mock tree without ascendancies blocks preserves backward-compatible class count
      const engMinimal = path.join(tmp, "eng-minimal");
      fs.mkdirSync(path.join(engMinimal, "PoE2", "TreeData", "0_5"), { recursive: true });
      fs.writeFileSync(
        path.join(engMinimal, "PoE2", "TreeData", "0_5", "tree.lua"),
        makeMinimalMockTreeLua(8),
        "utf8",
      );
      const outMinimal = await createEngineDirFactProbeRunner(engMinimal)(classAssertion, card);
      assert.equal(outMinimal.passed, true, outMinimal.detail);
      assert.equal(outMinimal.actual, 8);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("splits active 1.0 tree overlay patch from native 0.5.5 engine data during transitional verification", async () => {
    const { assetsRoot } = readBundledTree10Lua();
    const store = new GameDataStore({ assetsDir: assetsRoot });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-transitional-eng-"));
    try {
      const engDir = path.join(tmp, "engine");
      const cacheDir = path.join(tmp, "cache");
      fs.mkdirSync(path.join(engDir, "PoE2", "Classes"), { recursive: true });
      fs.mkdirSync(path.join(engDir, "PoE2", "Data"), { recursive: true });
      fs.mkdirSync(path.join(engDir, "PoE2", "TreeData", "0_5"), { recursive: true });
      fs.writeFileSync(
        path.join(engDir, "PoE2", "Classes", "PassiveTree.lua"),
        "-- mock\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(engDir, "PoE2", "TreeData", "0_5", "tree.lua"),
        makeAscendancyTreeLua(8),
        "utf8",
      );
      fs.writeFileSync(
        path.join(engDir, "PoE2", "Data", "Misc.lua"),
        '["BaseIgniteDuration"] = 4,\n',
        "utf8",
      );

      const env: NodeJS.ProcessEnv = { POB2_CACHE_DIR: cacheDir };
      assert.equal(detectInstalledEnginePatch(engDir, { assetsDir: assetsRoot, env }), "1.0");

      const slugs = ["classes_released_vs_1_0_upcoming", "ignite_flammability_system"];
      const report = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: engDir,
        env,
        slugs,
      });

      assert.equal(report.activeEnginePatch, "1.0");
      assert.equal(report.nativeEngineDataPatch, "0.5");
      assert.equal(report.verifiedCount, 2);
      assert.equal(report.needsReviewCount, 0);

      // Full-catalog verification on transitional 0.5.5 + 1.0 overlay keeps unprobed 0.5.5 cards unprobed (0 risk10 false positives)
      const fullTransitional = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: engDir,
        env,
      });
      assert.equal(fullTransitional.activeEnginePatch, "1.0");
      assert.equal(fullTransitional.nativeEngineDataPatch, "0.5");
      const unprobedFalsePositives = fullTransitional.entries.filter(
        (e) => e.assertionsTotal === 0 && e.status === "needs_review",
      );
      assert.deepEqual(unprobedFalsePositives, []);
      assert.ok(fullTransitional.unprobedCount > 0);

      // Plain groundQuery and groundBatchQuery match verifyGroundFactCards 100% under transitional
      // 0.5.5 + 1.0 overlay: unprobed 0.5.5 data cards stay free of [待复核] while keystone cards
      // evaluate against the active 1.0 tree overlay and stay verified_1_0.
      const legacyStore = createLegacy055WaystoneStore(tmp, assetsRoot);
      const plainWaystone = groundQuery("waystone portals", {
        store: legacyStore,
        assetsDir: assetsRoot,
        engineDir: engDir,
        env,
      });
      assert.equal(plainWaystone.activeEnginePatch, "1.0");
      const waystoneCard = plainWaystone.cards.find(
        (c) => c.slug === "waystone_revives_portal_scaling",
      );
      assert.ok(waystoneCard !== undefined);
      assert.equal(waystoneCard.risk10?.status, "verified_0_5_5");
      assert.equal(waystoneCard.reviewBadge, undefined);

      const plainBatch = groundBatchQuery(
        ["waystone portals", "avatar of fire", "ignite flammability"],
        {
          store: legacyStore,
          assetsDir: assetsRoot,
          engineDir: engDir,
          env,
        },
      );
      assert.equal(plainBatch.activeEnginePatch, "1.0");
      const batchWaystone = plainBatch.cards.find(
        (c) => c.slug === "waystone_revives_portal_scaling",
      );
      assert.equal(batchWaystone?.risk10?.status, "verified_0_5_5");
      assert.equal(batchWaystone?.reviewBadge, undefined);
      const batchAof = plainBatch.cards.find((c) => c.slug === "keystone_avatar_of_fire");
      assert.equal(batchAof?.risk10?.status, "verified_1_0");
      assert.equal(batchAof?.reviewBadge, undefined);
      const batchIgnite = plainBatch.cards.find((c) => c.slug === "ignite_flammability_system");
      assert.equal(batchIgnite?.patchVerified, "1.0.0");
      assert.equal(batchIgnite?.risk10?.status, "verified_1_0");
      assert.equal(batchIgnite?.reviewBadge, undefined);

      // Explicit activeEnginePatch="1.0" override still flags 0.5.5 data cards as [待复核]
      const explicitWaystone = groundQuery("waystone portals", {
        store: legacyStore,
        assetsDir: assetsRoot,
        engineDir: engDir,
        env,
        activeEnginePatch: "1.0",
      });
      const explicitWaystoneCard = explicitWaystone.cards.find(
        (c) => c.slug === "waystone_revives_portal_scaling",
      );
      assert.equal(explicitWaystoneCard?.risk10?.status, "needs_review_1_0");
      assert.equal(explicitWaystoneCard?.reviewBadge, "[待复核]");

      const classesEntry = report.entries.find(
        (e) => e.slug === "classes_released_vs_1_0_upcoming",
      );
      assert.equal(classesEntry?.status, "verified");
      assert.equal(classesEntry?.results[0]?.actual, 10);

      const igniteEntry = report.entries.find((e) => e.slug === "ignite_flammability_system");
      assert.equal(igniteEntry?.status, "verified");
      assert.equal(igniteEntry?.results[0]?.actual, 4);

      // Explicit activeEnginePatch override still forces Data/Misc.lua to 1.0 expectation (5)
      const forced10 = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: engDir,
        env,
        slugs,
        activeEnginePatch: "1.0.0",
      });
      assert.equal(forced10.verifiedCount, 1);
      assert.equal(forced10.needsReviewCount, 1);
      const forcedIgnite = forced10.entries.find((e) => e.slug === "ignite_flammability_system");
      assert.equal(forcedIgnite?.status, "needs_review");
      assert.equal(forcedIgnite?.results[0]?.actual, 4);

      // Reverse override: explicit 0.5.5 on active 1.0 overlay expects 8 playable classes -> surfaces 10 playable / 12 raw detail
      const forced055 = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: engDir,
        env,
        slugs,
        activeEnginePatch: "0.5.5",
      });
      assert.equal(forced055.verifiedCount, 1);
      assert.equal(forced055.needsReviewCount, 1);
      const forcedClasses = forced055.entries.find(
        (e) => e.slug === "classes_released_vs_1_0_upcoming",
      );
      assert.equal(forcedClasses?.status, "needs_review");
      assert.equal(forcedClasses?.results[0]?.actual, 10);
      assert.ok(
        forcedClasses?.reasons.some((r) => r.includes("10 playable / 12 raw in tree.lua")),
        `Expected playable/raw detail, got: ${JSON.stringify(forcedClasses?.reasons)}`,
      );

      // Disabling the 1.0 overlay on a real-layout engine falls back cleanly to 0.5 / 8 playable classes
      const disabledEnv: NodeJS.ProcessEnv = {
        POB2_CACHE_DIR: cacheDir,
        POB2_DISABLE_TREE_1_0_OVERLAY: "1",
      };
      assert.equal(
        detectInstalledEnginePatch(engDir, { assetsDir: assetsRoot, env: disabledEnv }),
        "0.5",
      );
      const disabledReport = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: engDir,
        env: disabledEnv,
        slugs,
      });
      assert.equal(disabledReport.activeEnginePatch, "0.5");
      assert.equal(disabledReport.nativeEngineDataPatch, "0.5");
      assert.equal(disabledReport.verifiedCount, 2);
      assert.equal(disabledReport.needsReviewCount, 0);
      assert.equal(
        disabledReport.entries.find((e) => e.slug === "classes_released_vs_1_0_upcoming")
          ?.results[0]?.actual,
        8,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("evaluates native TreeData/1_0 engines against 1.0 expectations and catches BaseIgniteDuration drift", async () => {
    const { assetsRoot, treeLua: realTree10 } = readBundledTree10Lua();
    const store = new GameDataStore({ assetsDir: assetsRoot });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-native-1_0-eng-"));
    try {
      const engDir = path.join(tmp, "native-1_0");
      fs.mkdirSync(path.join(engDir, "PoE2", "Data"), { recursive: true });
      fs.mkdirSync(path.join(engDir, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(
        path.join(engDir, "PoE2", "TreeData", "1_0", "tree.lua"),
        realTree10,
        "utf8",
      );
      fs.writeFileSync(
        path.join(engDir, "PoE2", "Data", "Misc.lua"),
        '["BaseIgniteDuration"] = 5,\n',
        "utf8",
      );

      const slugs = ["classes_released_vs_1_0_upcoming", "ignite_flammability_system"];
      const okReport = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: engDir,
        slugs,
      });
      assert.equal(okReport.activeEnginePatch, "1.0");
      assert.equal(okReport.nativeEngineDataPatch, "1.0");
      assert.equal(okReport.verifiedCount, 2);
      assert.equal(okReport.needsReviewCount, 0);

      // Full-catalog verification under native TreeData/1_0 produces 0 unprobed risk-card false
      // positives for all 59 1.0-verified SSOT cards, while still flagging any unprobed 0.5.5 card.
      const fullNative10 = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: engDir,
      });
      assert.equal(fullNative10.activeEnginePatch, "1.0");
      assert.equal(fullNative10.nativeEngineDataPatch, "1.0");
      assert.deepEqual(
        fullNative10.entries.filter((e) => e.assertionsTotal === 0 && e.status === "needs_review"),
        [],
      );

      const legacyStore = createLegacy055WaystoneStore(tmp, assetsRoot);
      const fullLegacy10 = await verifyGroundFactCards(undefined, {
        store: legacyStore,
        assetsDir: assetsRoot,
        engineDir: engDir,
      });
      const unprobedRiskFlagged = fullLegacy10.entries.filter(
        (e) => e.assertionsTotal === 0 && e.status === "needs_review",
      );
      assert.ok(
        unprobedRiskFlagged.length > 0,
        "native 1.0 engine must flag unprobed 0.5.5 risk cards as needs_review",
      );

      // Stale BaseIgniteDuration = 4 under native TreeData/1_0 must flag drift
      fs.writeFileSync(
        path.join(engDir, "PoE2", "Data", "Misc.lua"),
        '["BaseIgniteDuration"] = 4,\n',
        "utf8",
      );
      const driftReport = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: engDir,
        slugs,
      });
      assert.equal(driftReport.verifiedCount, 1);
      assert.equal(driftReport.needsReviewCount, 1);
      const driftedIgnite = driftReport.entries.find(
        (e) => e.slug === "ignite_flammability_system",
      );
      assert.equal(driftedIgnite?.status, "needs_review");
      assert.equal(driftedIgnite?.results[0]?.actual, 4);
      assert.ok(driftedIgnite?.reasons.some((r) => r.includes("5") && r.includes("4")));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("classifies PoB2 0.25.0 hybrid native TreeData/1_0 + pre-unpack 0.5.5 Data/Misc.lua as nativeEngineDataPatch 0.5 while still catching 1.0 single-constant drift", async () => {
    const { assetsRoot, treeLua: realTree10 } = readBundledTree10Lua();
    const store = new GameDataStore({ assetsDir: assetsRoot });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-025-hybrid-eng-"));
    try {
      const engDir = path.join(tmp, "pob2-025-hybrid");
      fs.mkdirSync(path.join(engDir, "PoE2", "Data"), { recursive: true });
      fs.mkdirSync(path.join(engDir, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(
        path.join(engDir, "PoE2", "TreeData", "1_0", "tree.lua"),
        realTree10,
        "utf8",
      );
      fs.writeFileSync(
        path.join(engDir, "PoE2", "Data", "Misc.lua"),
        [
          '["BasePercentDamageDeflected"] = 40,',
          '["base_critical_hit_damage_bonus"] = 100,',
          '["object_inherent_base_maximum_block_%_from_ot"] = 50,',
          '["can_evade_spells"] = 1,',
          '["DefaultMaxEvadeChancePercent"] = 95,',
          '["BaseShieldRegenCooldownTimeMs"] = 4000,',
          '["BaseBleedingDuration"] = 5,',
          '["BasePoisonDuration"] = 2,',
          '["BaseIgniteDuration"] = 4,',
          '["BaseShockDuration"] = 8,',
          '["PlayerAilmentThresholdLifeFactor"] = 0.5,',
          '["CullingStrikeNormalThreshold"] = 35,',
          '["CullingStrikeUniqueThreshold"] = 5,',
          '["EffectiveMaxDamageForLeech"] = 40000,',
          '["dodge_roll_sprint_minimum_time_ms"] = 100,',
          '["AtlasPassiveRespecCost"] = 5000,',
          '["max_endurance_charges"] = 3,',
          '["max_frenzy_charges"] = 3,',
          '["max_power_charges"] = 3,',
          "",
        ].join("\n"),
        "utf8",
      );

      // Native TreeData/1_0 retires overlay automatically while Data/Misc.lua 4/2/5 stays 0.5.
      assert.equal(
        findTreeLua(engDir, undefined, { assetsDir: assetsRoot })?.filePath,
        path.join(engDir, "PoE2", "TreeData", "1_0", "tree.lua"),
      );
      assert.equal(detectInstalledEnginePatch(engDir, { assetsDir: assetsRoot }), "1.0");
      assert.equal(detectNativeEngineDataPatch(engDir, { assetsDir: assetsRoot }), "0.5");

      const fullHybrid = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: engDir,
      });
      assert.equal(fullHybrid.activeEnginePatch, "1.0");
      assert.equal(fullHybrid.nativeEngineDataPatch, "0.5");
      assert.equal(fullHybrid.needsReviewCount, 0);
      assert.equal(
        fullHybrid.entries.find((e) => e.slug === "classes_released_vs_1_0_upcoming")?.results[0]
          ?.actual,
        10,
      );
      assert.equal(
        fullHybrid.entries.find((e) => e.slug === "ignite_flammability_system")?.results[0]?.actual,
        4,
      );

      // Plain groundQuery aligns with verifyGroundFactCards: unprobed 0.5.5 cards remain clean.
      const legacyStore = createLegacy055WaystoneStore(tmp, assetsRoot);
      const hybridWaystone = groundQuery("waystone portals", {
        store: legacyStore,
        assetsDir: assetsRoot,
        engineDir: engDir,
      });
      assert.equal(hybridWaystone.activeEnginePatch, "1.0");
      const wsCard = hybridWaystone.cards.find((c) => c.slug === "waystone_revives_portal_scaling");
      assert.equal(wsCard?.risk10?.status, "verified_0_5_5");
      assert.equal(wsCard?.reviewBadge, undefined);

      // Post-unpack 1.0 Misc.lua where BasePoisonDuration=4 (unpacked) but BaseIgniteDuration=4 (drifted)
      // MUST still resolve nativeEngineDataPatch="1.0" and fail ignite_flammability_system.
      fs.writeFileSync(
        path.join(engDir, "PoE2", "Data", "Misc.lua"),
        [
          '["BaseBleedingDuration"] = 5,',
          '["BasePoisonDuration"] = 4,',
          '["BaseIgniteDuration"] = 4,',
          "",
        ].join("\n"),
        "utf8",
      );
      assert.equal(detectNativeEngineDataPatch(engDir, { assetsDir: assetsRoot }), "1.0");
      const singleDrift = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: engDir,
        slugs: ["classes_released_vs_1_0_upcoming", "ignite_flammability_system"],
      });
      assert.equal(singleDrift.nativeEngineDataPatch, "1.0");
      assert.equal(singleDrift.needsReviewCount, 1);
      assert.equal(
        singleDrift.entries.find((e) => e.slug === "ignite_flammability_system")?.status,
        "needs_review",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps patchVerified 1.0 cards as verified_1_0 across engine patches and resolves risk patch options", () => {
    // Cards already verified to 1.0.x must stay verified_1_0 even on a 0.5 / 0.5.5 transitional engine.
    for (const activeEnginePatch of ["0.5", "0.5.5", undefined, "1.0", "1.0.0"] as const) {
      const meta = getGround10RiskMeta("ignite_flammability_system", {
        patchVerified: "1.0.0",
        activeEnginePatch,
      });
      assert.equal(meta?.status, "verified_1_0");
    }

    // Cards still verified at 0.5.5 flip to needs_review_1_0 only under a 1.x active engine patch.
    assert.equal(
      getGround10RiskMeta("waystone_revives_portal_scaling", {
        patchVerified: "0.5.5",
        activeEnginePatch: "1.0",
      })?.status,
      "needs_review_1_0",
    );
    assert.equal(
      getGround10RiskMeta("waystone_revives_portal_scaling", {
        patchVerified: "0.5.5",
        activeEnginePatch: "0.5",
      })?.status,
      "verified_0_5_5",
    );
    assert.equal(
      getGround10RiskMeta("waystone_revives_portal_scaling", {
        patchVerified: "0.5.5",
      })?.status,
      "verified_0_5_5",
    );

    // resolveCardRiskPatch strongly-typed options: explicit wins, transitional splits keystone vs data,
    // and null nativeEngineDataPatch falls back to activeEnginePatch.
    assert.equal(
      resolveCardRiskPatch({
        card: { category: "combat" },
        activeEnginePatch: "1.0",
        nativeEngineDataPatch: "0.5",
        explicitEnginePatch: "1.0.0",
      }),
      "1.0.0",
    );
    assert.equal(
      resolveCardRiskPatch({
        card: { category: "keystone" },
        activeEnginePatch: "1.0",
        nativeEngineDataPatch: "0.5",
        explicitEnginePatch: null,
      }),
      "1.0",
    );
    assert.equal(
      resolveCardRiskPatch({
        card: { category: "combat" },
        activeEnginePatch: "1.0",
        nativeEngineDataPatch: "0.5",
        explicitEnginePatch: null,
      }),
      "0.5",
    );
    assert.equal(
      resolveCardRiskPatch({
        card: { category: "combat" },
        activeEnginePatch: "1.0",
        nativeEngineDataPatch: null,
        explicitEnginePatch: null,
      }),
      "1.0",
    );
    assert.equal(
      resolveCardRiskPatch({
        card: { category: "keystone" },
        activeEnginePatch: null,
        nativeEngineDataPatch: "0.5",
        explicitEnginePatch: undefined,
      }),
      "0.5",
    );
    assert.equal(
      resolveCardRiskPatch({
        card: { category: "combat" },
        activeEnginePatch: "   ",
        nativeEngineDataPatch: null,
        explicitEnginePatch: "",
      }),
      null,
    );
  });

  it("resolves charms_base_file_present across legacy Data/Bases/charm.lua and 1.0 Data/Bases/flask.lua", async () => {
    const store = new GameDataStore();
    const card = store
      .getFactCardIndex()
      .cards.find((c) => c.slug === "charms_replace_utility_flasks");
    assert.ok(card !== undefined);
    const probe = getFactCardProbeAssertions("charms_replace_utility_flasks").find(
      (a) => a.id === "charms_base_file_present",
    );
    assert.ok(probe !== undefined);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-charms-fallback-"));
    try {
      const engLegacy = path.join(tmp, "eng-0_5");
      fs.mkdirSync(path.join(engLegacy, "PoE2", "Data", "Bases"), { recursive: true });
      fs.writeFileSync(
        path.join(engLegacy, "PoE2", "Data", "Bases", "charm.lua"),
        'itemBases["Thawing Charm"] = { type = "Charm" }\n',
        "utf8",
      );
      const resLegacy = await createEngineDirFactProbeRunner(engLegacy)(probe, card);
      assert.equal(resLegacy.passed, true, resLegacy.detail);

      const eng10 = path.join(tmp, "eng-1_0");
      fs.mkdirSync(path.join(eng10, "PoE2", "Data", "Bases"), { recursive: true });
      fs.writeFileSync(
        path.join(eng10, "PoE2", "Data", "Bases", "flask.lua"),
        'itemBases["Metadata/Items/Flasks/CharmCold"] = { name = "Thawing Charm", type = "Charm" }\n',
        "utf8",
      );
      const res10 = await createEngineDirFactProbeRunner(eng10)(probe, card);
      assert.equal(res10.passed, true, res10.detail);

      const engMissing = path.join(tmp, "eng-missing");
      fs.mkdirSync(path.join(engMissing, "PoE2", "Data", "Bases"), { recursive: true });
      fs.writeFileSync(
        path.join(engMissing, "PoE2", "Data", "Bases", "flask.lua"),
        'itemBases["Metadata/Items/Flasks/Life1"] = { name = "Lesser Life Flask", type = "Flask" }\n',
        "utf8",
      );
      const resMissing = await createEngineDirFactProbeRunner(engMissing)(probe, card);
      assert.equal(resMissing.passed, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("verifies Necrotic Poison, Decay, Gas Cloud, and Max Charges probes cleanly across 0.5.5 and 1.0.0 engine fixtures", async () => {
    const { assetsRoot, treeLua: realTree10 } = readBundledTree10Lua();
    const store = new GameDataStore({ assetsDir: assetsRoot });
    const targetSlugs = [
      "necrotic_poison_1_0",
      "decay_debuff_1_0",
      "gas_cloud_1_0_mechanics",
      "maximum_charges_1_0_tree_cap",
    ] as const;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-1_0-four-probes-"));
    try {
      const eng10 = path.join(tmp, "eng-1_0");
      fs.mkdirSync(path.join(eng10, "PoE2", "Data", "Skills"), { recursive: true });
      fs.mkdirSync(path.join(eng10, "PoE2", "Modules"), { recursive: true });
      fs.mkdirSync(path.join(eng10, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(path.join(eng10, "PoE2", "TreeData", "1_0", "tree.lua"), realTree10, "utf8");
      fs.writeFileSync(
        path.join(eng10, "PoE2", "Data", "Misc.lua"),
        [
          '["BasePoisonDuration"] = 4,',
          '["AssasinNecroticPoisonDurationOverrideMs"] = 16000,',
          '["max_endurance_charges"] = 3,',
          '["max_frenzy_charges"] = 3,',
          '["max_power_charges"] = 3,',
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng10, "PoE2", "Data", "Skills", "act_int.lua"),
        '"base_decay_to_inflict_per_minute"\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng10, "PoE2", "Data", "Skills", "sup_int.lua"),
        '{ "support_decay_decay_inflicted_+%_final", 100 }\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng10, "PoE2", "Data", "Skills", "act_dex.lua"),
        'description = "cloud that inflicts Necrotic Poison on enemies within it."\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng10, "PoE2", "Data", "Skills", "act_str.lua"),
        'description = "leaving behind a growing gas cloud that inflicts Necrotic Poison"\n',
        "utf8",
      );

      const rep10 = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: eng10,
        slugs: targetSlugs,
      });
      assert.equal(rep10.verifiedCount, 4);
      assert.equal(rep10.needsReviewCount, 0);

      const eng05 = path.join(tmp, "eng-0_5");
      fs.mkdirSync(path.join(eng05, "PoE2", "Data", "Skills"), { recursive: true });
      fs.mkdirSync(path.join(eng05, "PoE2", "Modules"), { recursive: true });
      fs.mkdirSync(path.join(eng05, "PoE2", "TreeData", "0_5"), { recursive: true });
      fs.writeFileSync(
        path.join(eng05, "PoE2", "TreeData", "0_5", "tree.lua"),
        makeAscendancyTreeLua(8),
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng05, "PoE2", "Data", "Misc.lua"),
        [
          '["BasePoisonDuration"] = 2,',
          '["max_endurance_charges"] = 3,',
          '["max_frenzy_charges"] = 3,',
          '["max_power_charges"] = 3,',
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng05, "PoE2", "Data", "Skills", "act_int.lua"),
        "-- 0.5\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng05, "PoE2", "Data", "Skills", "sup_int.lua"),
        "-- 0.5\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng05, "PoE2", "Data", "Skills", "act_dex.lua"),
        "-- 0.5\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng05, "PoE2", "Data", "Skills", "act_str.lua"),
        "-- 0.5\n",
        "utf8",
      );

      const rep05 = await verifyGroundFactCards(undefined, {
        store,
        assetsDir: assetsRoot,
        engineDir: eng05,
        slugs: targetSlugs,
        env: { POB2_DISABLE_TREE_1_0_OVERLAY: "1" },
      });
      assert.equal(rep05.verifiedCount, 4);
      assert.equal(rep05.needsReviewCount, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  const liveEngineDir = resolveLiveEngineDir();
  it("verifies playable classes and ignite probes against live installed engine", {
    skip: liveEngineDir.length === 0,
  }, async () => {
    const { assetsRoot } = readBundledTree10Lua();
    const store = new GameDataStore({ assetsDir: assetsRoot });
    const report = await verifyGroundFactCards(undefined, {
      store,
      assetsDir: assetsRoot,
      engineDir: liveEngineDir,
      slugs: ["classes_released_vs_1_0_upcoming", "ignite_flammability_system"],
    });
    assert.equal(report.verifiedCount, 2);
    assert.equal(report.needsReviewCount, 0);
    for (const entry of report.entries) {
      assert.equal(entry.status, "verified");
      assert.equal(entry.assertionsFailed, 0);
    }

    const fullReport = await verifyGroundFactCards(undefined, {
      store,
      assetsDir: assetsRoot,
      engineDir: liveEngineDir,
    });
    const liveGameDir = resolveGameDir(liveEngineDir);
    const hasNative10Tree = fs.existsSync(path.join(liveGameDir, "TreeData", "1_0", "tree.lua"));
    const hasPassiveTreeLua = fs.existsSync(path.join(liveGameDir, "Classes", "PassiveTree.lua"));
    const expectOverlayActive =
      hasNative10Tree ||
      (hasPassiveTreeLua && !isTruthyEnv(process.env.POB2_DISABLE_TREE_1_0_OVERLAY));
    if (expectOverlayActive) {
      assert.equal(fullReport.activeEnginePatch, "1.0");
    } else {
      assert.equal(fullReport.activeEnginePatch, fullReport.nativeEngineDataPatch);
    }
    if (fullReport.nativeEngineDataPatch === "0.5") {
      assert.equal(fullReport.needsReviewCount, 0);
    } else if (fullReport.nativeEngineDataPatch === "1.0") {
      assert.equal(fullReport.needsReviewCount, 0);
      assert.ok(
        fullReport.verifiedCount >= 30,
        `Expected >=30 verified cards on 1.0, got ${fullReport.verifiedCount}`,
      );
    }
    assert.equal(fullReport.entries.filter((e) => e.assertionsFailed > 0).length, 0);
  });

  it("re-probes engine patch cache when switching POB2_TREE_1_0_LUA_PATH or mutating the overlay file in-place", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-overlay-cache-key-"));
    try {
      const engDir = path.join(tmp, "eng");
      const emptyAssets = path.join(tmp, "empty-assets");
      fs.mkdirSync(path.join(engDir, "PoE2", "TreeData", "0_5"), { recursive: true });
      fs.mkdirSync(emptyAssets, { recursive: true });
      fs.writeFileSync(path.join(engDir, "PoE2", "TreeData", "0_5", "tree.lua"), "return {}\n");

      const overlayA = path.join(tmp, "overlay_a.lua");
      const overlayB = path.join(tmp, "overlay_b.lua");
      fs.writeFileSync(overlayA, "return { classes = {} }\n", "utf8");
      fs.writeFileSync(overlayB, "", "utf8"); // empty -> non-usable overlay

      // 1. Valid explicit POB2_TREE_1_0_LUA_PATH A -> detects 1.0
      assert.equal(
        detectInstalledEnginePatch(engDir, {
          assetsDir: emptyAssets,
          env: { POB2_TREE_1_0_LUA_PATH: overlayA },
        }),
        "1.0",
      );

      // 2. Switch to distinct path B (empty) in the same process -> must NOT serve stale 1.0 cache
      assert.equal(
        detectInstalledEnginePatch(engDir, {
          assetsDir: emptyAssets,
          env: { POB2_TREE_1_0_LUA_PATH: overlayB },
        }),
        "0.5",
      );

      // 3. Mutate overlay B in-place to non-empty -> must re-probe and detect 1.0
      fs.writeFileSync(overlayB, "return { classes = { [1] = { name = 'Witch' } } }\n", "utf8");
      const future = new Date(Date.now() + 2000);
      fs.utimesSync(overlayB, future, future);
      assert.equal(
        detectInstalledEnginePatch(engDir, {
          assetsDir: emptyAssets,
          env: { POB2_TREE_1_0_LUA_PATH: overlayB },
        }),
        "1.0",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
