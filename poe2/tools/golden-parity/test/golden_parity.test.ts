// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  compareCommandResults,
  compareJsonValues,
  compareParityJson,
  sameKeySet,
  validateGteRegex,
  validateTabletInspectOutput,
  validateTabletRegexOutput,
  validateWaystoneRegexOutput,
} from "../src/comparator.js";
import { runStage3NoBuildSlotCheck, runStage3SetupCheck } from "../src/gates/stage3.js";
import {
  maskProductVersionField,
  normalizeCraftInspect,
  normalizeVersionOutput,
} from "../src/oracle/normalizers.js";
import {
  buildTargetEnv,
  createTempWorkDir,
  discoverEngineDir,
  discoverRepoRoot,
  parseJsonStdout,
  removeDirSafe,
  resolveCandidateTarget,
  resolveGtFixturesDir,
  resolveOracleTarget,
  resolveParityPaths,
  runCommandAsync,
  runCommandSync,
} from "../src/oracle/targets.js";
import { runParityCli, runParitySuite, verifyGoldenFixtures } from "../src/run_parity.js";
import {
  DPS_TOLERANCE_RATIO,
  GOLDEN_PRIMARY_DPS,
  INTENTIONAL_TIGHTENING_RULES,
  type ParityTarget,
} from "../src/types.js";

describe("golden-parity fixtures, comparator, and Oracle/TS wiring", () => {
  it("verifies all offline golden fixtures, manifests, workloads, and SSOT links", async () => {
    const repoRoot = discoverRepoRoot();
    const paths = resolveParityPaths(repoRoot);
    const checks = verifyGoldenFixtures(paths);

    assert.equal(checks.length, 4);
    for (const check of checks) {
      assert.equal(check.passed, true, `${check.name}: ${check.detail}`);
    }

    const report = await runParitySuite("fixtures", repoRoot);
    assert.equal(report.ok, true);
    assert.equal(report.failedCount, 0);
    assert.equal(await runParityCli(["--suite", "fixtures", "--root", repoRoot]), 0);
  });

  // A release bumps the product version; the recorded snapshots must not need an edit for it.
  it("compares the product version by shape, so a release does not touch the snapshots", () => {
    const recorded = normalizeVersionOutput("pob2, version 0.2.21\n", null);
    assert.deepEqual(recorded, normalizeVersionOutput("pob2 9.8.7-rc.1 (poe2)\n", null));
    assert.deepEqual(
      recorded,
      normalizeVersionOutput("", { ok: true, game: "poe2", name: "pob2", version: "0.3.0" }),
    );
    assert.notDeepEqual(recorded, normalizeVersionOutput("pob2 (poe2)\n", null));
    assert.notDeepEqual(recorded, normalizeVersionOutput("", { name: "pob2", version: "dev" }));
    for (const drifted of [{ name: "pob2", cliVersion: "0.3.0" }, { meta: { version: "0.3.0" } }]) {
      assert.notDeepEqual(recorded, normalizeVersionOutput(JSON.stringify(drifted), drifted));
    }

    const about = { ok: true, package: "pob4agents2", version: "0.2.21", lang: "zh-CN" };
    assert.deepEqual(
      maskProductVersionField(about),
      maskProductVersionField({ ...about, version: "1.0.0" }),
    );
    assert.notDeepEqual(
      maskProductVersionField(about),
      maskProductVersionField({ ...about, version: "" }),
    );
    assert.deepEqual(maskProductVersionField({ ok: true }), { ok: true });
    assert.equal(maskProductVersionField(null), null);
  });

  it("diffs Oracle vs Candidate JSON with numeric tolerances and volatile-key ignoring", () => {
    const oraclePayload = {
      ok: true,
      game: "poe2",
      pid: 1001,
      elapsedMs: 12.3,
      primaryDps: GOLDEN_PRIMARY_DPS,
      life: 2409,
      build: { level: 92, className: "Mercenary" },
    };
    const withinTolCandidate = {
      ok: true,
      game: "poe2",
      pid: 9999,
      elapsedMs: 4.1,
      primaryDps: GOLDEN_PRIMARY_DPS * 1.0005,
      life: 2409,
      build: { level: 92, className: "Mercenary" },
    };

    const okCmp = compareJsonValues(oraclePayload, withinTolCandidate, {
      pathTolerances: { "$.primaryDps": { rel: DPS_TOLERANCE_RATIO } },
    });
    assert.equal(okCmp.passed, true, JSON.stringify(okCmp.diffs));

    const driftedCandidate = {
      ok: true,
      game: "poe2",
      primaryDps: GOLDEN_PRIMARY_DPS * 1.02,
      life: "2409",
      build: { level: 92 },
      extraKey: true,
    };
    const badCmp = compareJsonValues(oraclePayload, driftedCandidate, {
      pathTolerances: { "$.primaryDps": { rel: DPS_TOLERANCE_RATIO } },
    });
    assert.equal(badCmp.passed, false);
    assert.ok(badCmp.diffs.some((d) => d.path === "$.primaryDps" && d.kind === "value_mismatch"));
    assert.ok(badCmp.diffs.some((d) => d.path === "$.life" && d.kind === "type_mismatch"));
    assert.ok(
      badCmp.diffs.some((d) => d.path === "$.build.className" && d.kind === "missing_in_candidate"),
    );
    assert.ok(badCmp.diffs.some((d) => d.path === "$.extraKey" && d.kind === "extra_in_candidate"));
  });

  it("validates Gate 2 tablet inspect and Gate 3 regex / gteIntRegex contracts", () => {
    assert.equal(validateGteRegex("[89]\\d|\\d{3,}", 80), null);
    assert.notEqual(validateGteRegex("[789]\\d|\\d{3,}", 80), null);

    assert.equal(sameKeySet({ ok: true, game: "poe2", life: 1 }, ["ok", "game", "life"]), true);
    assert.equal(sameKeySet({ ok: true }, ["ok", "game"]), false);

    const tabletPass = validateTabletInspectOutput(
      {
        ok: true,
        game: "poe2",
        canonicalBase: "Breach Tablet",
        rarity: "Magic",
        uniqueName: null,
        usesRemaining: 10,
        maxUses: 10,
        corrupted: false,
        prefixCount: 1,
        suffixCount: 0,
        openSlots: { openPrefix: 0, openSuffix: 1 },
        verdict: "UPGRADE_CANDIDATE",
        weightDisclosure: "R-10: DropChance=1 weights are undisclosed.",
      },
      {
        canonicalBase: "Breach Tablet",
        rarity: "Magic",
        uniqueName: null,
        usesRemaining: 10,
        maxUses: 10,
        corrupted: false,
        prefixCount: 1,
        suffixCount: 0,
        openPrefix: 0,
        openSuffix: 1,
        verdict: "UPGRADE_CANDIDATE",
        requireWeightDisclosure: true,
      },
    );
    assert.deepEqual(tabletPass, []);

    const tabletFail = validateTabletInspectOutput(
      {
        ok: true,
        game: "poe2",
        canonicalBase: "Breach Tablet",
        rarity: "Magic",
        usesRemaining: 10,
        maxUses: 10,
        verdict: "UPGRADE_CANDIDATE",
        weightDisclosure: "",
      },
      {
        canonicalBase: "Breach Tablet",
        rarity: "Magic",
        usesRemaining: 10,
        maxUses: 10,
        verdict: "UPGRADE_CANDIDATE",
        requireWeightDisclosure: true,
      },
    );
    assert.ok(tabletFail.some((e) => e.includes("weightDisclosure")));

    const targetMap = new Map<string, string>([
      ["no_regen", "Players cannot Regenerate Life, Mana or Energy Shield"],
      ["minus_max_res", "-#% maximum Player Resistances"],
    ]);
    const decoys = ["Monsters fire 2 additional Projectiles"];

    const goodRegex = '"!regen|max" "qu.*([89]\\d|\\d{3,})"';
    const waystonePass = validateWaystoneRegexOutput(
      {
        ok: true,
        game: "poe2",
        regex: goodRegex,
        charCount: [...goodRegex].length,
        maxChars: 50,
        coveredTargets: ["no_regen", "minus_max_res"],
        numericFilters: { minQuant: 80, minQuantRegex: "[89]\\d|\\d{3,}" },
      },
      targetMap,
      decoys,
      80,
    );
    assert.deepEqual(waystonePass, []);

    const leakyRegex = '"!regen|proj"';
    const waystoneFail = validateWaystoneRegexOutput(
      {
        ok: true,
        game: "poe2",
        regex: leakyRegex,
        charCount: [...leakyRegex].length,
        maxChars: 50,
        coveredTargets: ["no_regen"],
      },
      targetMap,
      decoys,
      null,
    );
    assert.ok(waystoneFail.some((e) => e.includes("matched decoy")));
  });

  it("wires Oracle/TS paths, strips POB_* env leakage, and runs end-to-end command parity", async () => {
    const paths = resolveParityPaths(discoverRepoRoot());
    const oracle = resolveOracleTarget(paths);
    const candidate = resolveCandidateTarget(paths);

    assert.equal(oracle.id, "oracle");
    assert.equal(candidate.id, "candidate");
    assert.equal(oracle.env.POB2_OFFLINE, "1");
    assert.equal(
      Object.keys(buildTargetEnv(paths, oracle.runtimeDir)).some((k) => k.startsWith("POB_")),
      false,
    );

    const parsed = parseJsonStdout('noise\n{"ok":true,"game":"poe2"}\n');
    assert.equal(parsed.ok, true);

    const mockOracleRes = runCommandSync({
      bin: process.execPath,
      args: ["-e", 'console.log(JSON.stringify({ok:true,game:"poe2",pid:11,score:965}))'],
    });
    const mockCandRes = await runCommandAsync({
      bin: process.execPath,
      args: ["-e", 'console.log(JSON.stringify({ok:true,game:"poe2",pid:22,score:965}))'],
    });
    const cmp = compareCommandResults(mockOracleRes, mockCandRes);
    assert.equal(cmp.passed, true, JSON.stringify(cmp.diffs));

    const mismatchCand = runCommandSync({
      bin: process.execPath,
      args: ["-e", 'console.log(JSON.stringify({ok:false,game:"poe2"})); process.exit(1);'],
    });
    const badCmp = compareCommandResults(mockOracleRes, mismatchCand);
    assert.equal(badCmp.passed, false);
    assert.ok(badCmp.diffs.some((d) => d.kind === "exit_code_mismatch"));
  });

  it("supports Intentional Tightening (#TG-TS1/#TG-TS3) without false exit_code_mismatch failures", () => {
    const oracleNoOp = {
      exitCode: 0,
      stdout: JSON.stringify({ ok: true, game: "poe2", noOp: true }),
      stderr: "",
      elapsedMs: 1,
      json: { ok: true, game: "poe2", noOp: true },
      jsonError: null,
      spawnError: null,
    };
    const candNoOpTightened = {
      exitCode: 1,
      stdout: JSON.stringify({
        ok: false,
        game: "poe2",
        errorKind: "NoOp",
        code: "POE2-NO-OP",
        error: "what-if mutation was a no-op",
      }),
      stderr: "",
      elapsedMs: 1,
      json: {
        ok: false,
        game: "poe2",
        errorKind: "NoOp",
        code: "POE2-NO-OP",
        error: "what-if mutation was a no-op",
      },
      jsonError: null,
      spawnError: null,
    };

    const tightenedPass = compareCommandResults(oracleNoOp, candNoOpTightened, {
      intentionalTightening: INTENTIONAL_TIGHTENING_RULES.TG_TS3_NO_OP_FAIL_FAST,
    });
    assert.equal(tightenedPass.passed, true, JSON.stringify(tightenedPass.diffs));
    assert.equal(tightenedPass.tighteningApplied, "TG-TS3");

    const untightenedFail = compareCommandResults(oracleNoOp, oracleNoOp, {
      intentionalTightening: INTENTIONAL_TIGHTENING_RULES.TG_TS3_NO_OP_FAIL_FAST,
    });
    assert.equal(untightenedFail.passed, false);
    assert.ok(untightenedFail.diffs.some((d) => d.kind === "tightening_violation"));

    const sentinel = "POB2_CHAOS_C23_INLINE_SENTINEL_DO_NOT_ECHO";
    const candZeroEcho = {
      exitCode: 1,
      stdout: JSON.stringify({
        ok: false,
        game: "poe2",
        code: "POE2-INPUT-TOO-LARGE",
        error: "Inline input exceeds 4096 chars",
      }),
      stderr: "",
      elapsedMs: 1,
      json: {
        ok: false,
        game: "poe2",
        code: "POE2-INPUT-TOO-LARGE",
        error: "Inline input exceeds 4096 chars",
      },
      jsonError: null,
      spawnError: null,
    };
    const zeroEchoPass = compareCommandResults(oracleNoOp, candZeroEcho, {
      intentionalTightening: {
        ...INTENTIONAL_TIGHTENING_RULES.TG_TS1_INLINE_INPUT_GUARD,
        requireZeroEchoOf: sentinel,
      },
    });
    assert.equal(zeroEchoPass.passed, true, JSON.stringify(zeroEchoPass.diffs));

    const leakyEcho = {
      ...candZeroEcho,
      stderr: `rejected ${sentinel}`,
    };
    const zeroEchoFail = compareCommandResults(oracleNoOp, leakyEcho, {
      intentionalTightening: {
        ...INTENTIONAL_TIGHTENING_RULES.TG_TS1_INLINE_INPUT_GUARD,
        requireZeroEchoOf: sentinel,
      },
    });
    assert.equal(zeroEchoFail.passed, false);
    assert.ok(zeroEchoFail.diffs.some((d) => d.kind === "tightening_violation"));
  });

  it("supports compareParityJson, #34-B6 improvement rules, tablet regex validation, and dynamic env discovery", () => {
    const enrichedCmp = compareParityJson(
      { ok: true, game: "poe2", count: 5 },
      { ok: true, game: "poe2", count: 5, extraField: "allowed" },
      { allowExtraInCandidate: true },
    );
    assert.equal(enrichedCmp.passed, true);

    const oracleUnknownBase = {
      exitCode: 1,
      stdout: JSON.stringify({ ok: false, game: "poe2", code: "POE2-UNKNOWN-BASE" }),
      stderr: "",
      elapsedMs: 1,
      json: { ok: false, game: "poe2", code: "POE2-UNKNOWN-BASE" },
      jsonError: null,
      spawnError: null,
    };
    const candTabletFixed = {
      exitCode: 0,
      stdout: JSON.stringify({ ok: true, game: "poe2", baseSlug: "Ritual_Tablet" }),
      stderr: "",
      elapsedMs: 1,
      json: { ok: true, game: "poe2", baseSlug: "Ritual_Tablet" },
      jsonError: null,
      spawnError: null,
    };
    const b6Pass = compareCommandResults(oracleUnknownBase, candTabletFixed, {
      intentionalTightening: {
        ...INTENTIONAL_TIGHTENING_RULES.EMPIRICAL_34_B6_OFFICIAL_TABLET_BASES,
        assertCandidate: (c) =>
          typeof c.json === "object" &&
          c.json !== null &&
          Reflect.get(c.json, "baseSlug") === "Ritual_Tablet"
            ? []
            : ["missing Ritual_Tablet"],
      },
    });
    assert.equal(b6Pass.passed, true);
    assert.equal(b6Pass.tighteningApplied, "34-B6");

    const tabRePass = validateTabletRegexOutput(
      {
        ok: true,
        game: "poe2",
        regex: '"wombg|hiveb"',
        charCount: 13,
        maxChars: 50,
        coveredTargets: ["breach_wombgifts", "breach_hiveblood"],
      },
      ["Monsters have 20% increased Pack Size"],
      new Map([
        ["breach_wombgifts", "#% increased Quantity of Wombgifts found in Map"],
        ["breach_hiveblood", "#% increased Quantity of Hiveblood found in Map"],
      ]),
    );
    assert.deepEqual(tabRePass, []);

    const tabReDecoyFail = validateTabletRegexOutput(
      {
        ok: true,
        game: "poe2",
        regex: '"pack"',
        charCount: 6,
        maxChars: 50,
        coveredTargets: [],
      },
      ["Monsters have 20% increased Pack Size"],
    );
    assert.ok(tabReDecoyFail.some((e) => e.includes("matched decoy")));

    const tmpDir = createTempWorkDir("pob2-parity-env-");
    try {
      const fakeEngine = path.join(tmpDir, "pob4agents2", "engine");
      fs.mkdirSync(path.join(fakeEngine, "PoE2"), { recursive: true });
      fs.writeFileSync(path.join(fakeEngine, "PoE2", "lua51.dll"), "stub", "utf8");
      assert.equal(discoverEngineDir(undefined, { LOCALAPPDATA: tmpDir }), fakeEngine);
      assert.equal(discoverEngineDir(fakeEngine, {}), fakeEngine);
      assert.equal(
        discoverEngineDir(undefined, { LOCALAPPDATA: path.join(tmpDir, "empty") }),
        null,
      );
      assert.equal(resolveGtFixturesDir(undefined, {}), null);
      assert.equal(resolveGtFixturesDir(undefined, { POB2_GT_FIXTURES_DIR: tmpDir }), tmpDir);
    } finally {
      removeDirSafe(tmpDir);
    }
  });

  it("enforces Stage 3 setup (--all 6-dir + default workspace-only), POE2-NO-BUILD, and craftedSlot normalization", async () => {
    const pyInspect = normalizeCraftInspect({
      ok: true,
      game: "poe2",
      craftedSlot: { used: 1, limit: 1 },
    });
    const tsInspect = normalizeCraftInspect({
      ok: true,
      game: "poe2",
      craftedModCount: 1,
      craftedSlot: { count: 1, max: 1, occupied: true },
    });
    assert.equal(pyInspect?.craftedModCount, 1);
    assert.equal(tsInspect?.craftedModCount, 1);

    const paths = resolveParityPaths(discoverRepoRoot());
    const tmpDir = createTempWorkDir("pob2-parity-s3-mock-");
    try {
      const fakeEngine = path.join(tmpDir, "engine");
      fs.mkdirSync(path.join(fakeEngine, "PoE2"), { recursive: true });
      fs.writeFileSync(path.join(fakeEngine, "PoE2", "lua51.dll"), "stub", "utf8");

      const mockScript = path.join(tmpDir, "mock_cli.mjs");
      fs.writeFileSync(
        mockScript,
        `import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const cmd = args[0];
if (cmd === "setup") {
  const wsIdx = args.indexOf("--workspace");
  const ws = wsIdx >= 0 ? args[wsIdx + 1] : process.cwd();
  const isAll = args.includes("--all");
  const home = process.env.HOME || process.env.USERPROFILE || "";
  const dirs = [
    path.join(ws, ".claude", "skills", "pob2"),
    path.join(ws, ".dsh", "skills", "pob2"),
    path.join(ws, ".agents", "skills", "pob2"),
  ];
  if (isAll) {
    dirs.push(
      path.join(home, ".claude", "skills", "pob2"),
      path.join(home, ".dsh", "skills", "pob2"),
      path.join(home, ".agents", "skills", "pob2"),
    );
  }
  for (const d of dirs) {
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "SKILL.md"), "# mock", "utf8");
  }
  console.log(JSON.stringify({ ok: true, game: "poe2", targets: dirs.map((dir) => ({ dir })) }));
  process.exit(0);
}
if (cmd === "summary") {
  console.log(JSON.stringify({ ok: false, game: "poe2", code: "POE2-NO-BUILD", error: "Build slot has no build loaded" }));
  process.exit(1);
}
if (cmd === "stop") {
  console.log(JSON.stringify({ ok: true, game: "poe2", stopped: false }));
  process.exit(0);
}
process.exit(1);
`,
        "utf8",
      );

      const mockCandidate: ParityTarget = {
        id: "candidate",
        label: "Mock Stage 3 CLI",
        ready: true,
        runtimeDir: path.join(tmpDir, "rt"),
        env: buildTargetEnv(paths, path.join(tmpDir, "rt")),
        buildCommand: (cliArgs) => ({ bin: process.execPath, args: [mockScript, ...cliArgs] }),
      };

      const setupRes = await runStage3SetupCheck(paths, mockCandidate);
      assert.equal(setupRes.stage3CliDetected, true);
      assert.equal(setupRes.check.passed, true, setupRes.check.detail);

      const registered = new Map<string, Set<string>>([["summary", new Set()]]);
      const noBuildRes = await runStage3NoBuildSlotCheck(
        paths,
        mockCandidate,
        registered,
        { engineDir: fakeEngine },
        true,
      );
      assert.equal(noBuildRes.skipped, false);
      assert.equal(noBuildRes.passed, true, noBuildRes.detail);
    } finally {
      removeDirSafe(tmpDir);
    }
  });
});
