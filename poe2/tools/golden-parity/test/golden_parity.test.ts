// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  sameKeySet,
  validateGteRegex,
  validateTabletInspectOutput,
  validateTabletRegexOutput,
  validateWaystoneRegexOutput,
} from "../src/comparator.js";
import { runStage3SetupCheck } from "../src/gates/stage3.js";
import {
  preflightCandidate,
  runParityCli,
  runParitySuite,
  verifyGoldenFixtures,
} from "../src/run_parity.js";
import {
  buildTargetEnv,
  createTempWorkDir,
  discoverRepoRoot,
  parseJsonStdout,
  removeDirSafe,
  resolveCandidateTarget,
  resolveGtFixturesDir,
  resolveParityPaths,
  runCommandAsync,
  runCommandSync,
} from "../src/targets.js";
import { isRecord, type ParityTarget } from "../src/types.js";

describe("golden-parity fixtures, validators, and CLI target wiring", () => {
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

  it("rejects craft_cases.json entries whose matchingModIds are absent from the slug weight pool", () => {
    const repoRoot = discoverRepoRoot();
    const basePaths = resolveParityPaths(repoRoot);
    const tmpDir = createTempWorkDir("pob2-parity-bad-modid-");
    try {
      const badCasesPath = path.join(tmpDir, "craft_cases.json");
      const rawDoc: unknown = JSON.parse(fs.readFileSync(basePaths.craftCasesPath, "utf8"));
      assert.ok(isRecord(rawDoc) && Array.isArray(rawDoc.cases));
      const firstCase: unknown = rawDoc.cases[0];
      assert.ok(isRecord(firstCase) && Array.isArray(firstCase.targets));
      const secondTarget: unknown = firstCase.targets[1];
      assert.ok(isRecord(secondTarget) && Array.isArray(secondTarget.matchingModIds));
      secondTarget.matchingModIds.push("SpellCriticalStrikeChance6");
      fs.writeFileSync(badCasesPath, JSON.stringify(rawDoc, null, 2), "utf8");

      const checks = verifyGoldenFixtures({ ...basePaths, craftCasesPath: badCasesPath });
      const wl = checks.find((c) => c.name === "fixtures.workloads");
      assert.ok(wl !== undefined);
      assert.equal(wl.passed, false);
      assert.match(wl.detail, /wand_3t:Wands:SpellCriticalStrikeChance6/);
    } finally {
      removeDirSafe(tmpDir);
    }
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

  it("wires the CLI target, strips POB_* env leakage, and runs commands", async () => {
    const paths = resolveParityPaths(discoverRepoRoot());
    const candidate = resolveCandidateTarget(paths);

    assert.equal(candidate.env.POB2_OFFLINE, "1");
    assert.equal(
      Object.keys(buildTargetEnv(paths, candidate.runtimeDir)).some((k) => k.startsWith("POB_")),
      false,
    );
    const ownHome = path.join(candidate.runtimeDir, "home");
    assert.equal(candidate.env.HOME, ownHome);
    assert.equal(candidate.env.USERPROFILE, ownHome);
    assert.equal(buildTargetEnv(paths, "rt", { HOME: "h" }).HOME, "h");
    const developerEnv = [
      ["POB2_CACHE_DIR", "developer-cache"],
      ["POB2_CN_POESESSID", "developer-session"],
      ["POB2_LANG", "en"],
      ["POB2_PROXY", "http://127.0.0.1:9"],
      ["POESESSID", "developer-cookie"],
      ["POB2_ENGINE_DIR", "developer-engine"],
      ["Pob2_Slot", "developer-slot"],
    ] as const;
    const saved = developerEnv.map(([name]) => [name, process.env[name]] as const);
    for (const [name, value] of developerEnv) {
      process.env[name] = value;
    }
    try {
      const inherited = buildTargetEnv(paths, "rt");
      assert.equal(inherited.POB2_CACHE_DIR, undefined);
      assert.equal(inherited.POB2_CN_POESESSID, undefined);
      assert.equal(inherited.POB2_LANG, undefined);
      assert.equal(inherited.POB2_PROXY, undefined);
      assert.equal(inherited.POESESSID, undefined);
      assert.equal(inherited.Pob2_Slot, undefined);
      assert.equal(inherited.POB2_ENGINE_DIR, "developer-engine");
      assert.equal(inherited.POB2_OFFLINE, "1");
      assert.equal(buildTargetEnv(paths, "rt", { POB2_CN_POESESSID: "s" }).POB2_CN_POESESSID, "s");
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }

    const parsed = parseJsonStdout('noise\n{"ok":true,"game":"poe2"}\n');
    assert.equal(parsed.ok, true);

    const syncRes = runCommandSync({
      bin: process.execPath,
      args: ["-e", 'console.log(JSON.stringify({ok:true,game:"poe2",score:965}))'],
    });
    assert.equal(syncRes.exitCode, 0);
    assert.deepEqual(syncRes.json, { ok: true, game: "poe2", score: 965 });
    const asyncRes = await runCommandAsync({
      bin: process.execPath,
      args: ["-e", 'console.log(JSON.stringify({ok:true,game:"poe2",score:965}))'],
    });
    assert.equal(asyncRes.exitCode, 0);
    assert.deepEqual(asyncRes.json, syncRes.json);

    const failed = runCommandSync({
      bin: process.execPath,
      args: ["-e", 'console.log(JSON.stringify({ok:false,game:"poe2"})); process.exit(1);'],
    });
    assert.equal(failed.exitCode, 1);
    assert.deepEqual(failed.json, { ok: false, game: "poe2" });
  });

  it("reports a CLI that cannot start once, with the head of its stderr", () => {
    const paths = resolveParityPaths(discoverRepoRoot());
    const tmpDir = createTempWorkDir("pob2-parity-preflight-");
    try {
      const target = (label: string, script: string, ready = true): ParityTarget => {
        const file = path.join(tmpDir, `${label}.mjs`);
        fs.writeFileSync(file, script, "utf8");
        return {
          label,
          ready,
          runtimeDir: path.join(tmpDir, "rt"),
          env: buildTargetEnv(paths, path.join(tmpDir, "rt")),
          buildCommand: (cliArgs) => ({ bin: process.execPath, args: [file, ...cliArgs] }),
        };
      };

      assert.equal(
        preflightCandidate(paths, target("healthy", 'console.log("pob2 1.0.0");')),
        null,
      );

      const stderr = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
      const stale = preflightCandidate(
        paths,
        target("stale", `process.stderr.write(${JSON.stringify(stderr)}); process.exit(1);`),
      );
      assert.ok(stale !== null);
      assert.equal(stale.passed, false);
      assert.equal(stale.skipped, false);
      assert.match(stale.detail, /stale --version exited 1/);
      assert.match(stale.detail, /pnpm golden-parity/);
      assert.ok(
        stale.detail.endsWith(
          "stderr:\nline 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8",
        ),
      );

      const unbuilt = preflightCandidate(paths, target("unbuilt", "", false));
      assert.ok(unbuilt !== null);
      assert.equal(unbuilt.passed, false);
      assert.match(unbuilt.detail, /^unbuilt: the live suites did not run/);
    } finally {
      removeDirSafe(tmpDir);
    }
  });

  it("validates tablet regex output and resolves the GT fixtures dir", () => {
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

    const gtDir = path.resolve("gt-fixtures");
    assert.equal(resolveGtFixturesDir(undefined, {}), null);
    assert.equal(resolveGtFixturesDir(undefined, { POB2_GT_FIXTURES_DIR: gtDir }), gtDir);
  });

  it("enforces Stage 3 setup (--all 6-dir + default workspace-only)", async () => {
    const paths = resolveParityPaths(discoverRepoRoot());
    const tmpDir = createTempWorkDir("pob2-parity-s3-mock-");
    try {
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
process.exit(1);
`,
        "utf8",
      );

      const mockCandidate: ParityTarget = {
        label: "Mock Stage 3 CLI",
        ready: true,
        runtimeDir: path.join(tmpDir, "rt"),
        env: buildTargetEnv(paths, path.join(tmpDir, "rt")),
        buildCommand: (cliArgs) => ({ bin: process.execPath, args: [mockScript, ...cliArgs] }),
      };

      const setupRes = await runStage3SetupCheck(paths, mockCandidate);
      assert.equal(setupRes.stage3CliDetected, true);
      assert.equal(setupRes.check.passed, true, setupRes.check.detail);
    } finally {
      removeDirSafe(tmpDir);
    }
  });
});
