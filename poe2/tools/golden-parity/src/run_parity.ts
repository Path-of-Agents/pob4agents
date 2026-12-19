#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runGatesVerification } from "./gates/runner.js";
import { runGtFixturesVerification } from "./gt_fixtures_runner.js";
import { runOracleParity } from "./oracle/parity.js";
import { loadOracleSnapshots, missingOracleSnapshotKeys } from "./oracle/snapshots.js";
import {
  discoverRepoRoot,
  resolveCandidateTarget,
  resolveGtFixturesDir,
  resolveOracleTarget,
  resolveParityPaths,
  runCommandSync,
} from "./oracle/targets.js";
import {
  type GtConsistencySummary,
  isRecord,
  type ParityCheckRecord,
  type ParityPaths,
  type ParityRunOptions,
  type ParitySuiteName,
  type ParitySuiteReport,
  type ParityTarget,
} from "./types.js";

const VALID_SUITES: ReadonlySet<ParitySuiteName> = new Set([
  "fixtures",
  "gates",
  "oracle",
  "gt",
  "all",
]);

function isParitySuiteName(value: string): value is ParitySuiteName {
  return (
    value === "fixtures" ||
    value === "gates" ||
    value === "oracle" ||
    value === "gt" ||
    value === "all"
  );
}

function readJson(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export function verifyGoldenFixtures(paths: ParityPaths): ParityCheckRecord[] {
  const checks: ParityCheckRecord[] = [];

  // 1. Tablet manifest + 10 Ctrl+C sample files
  try {
    const manifest = readJson(paths.tabletsManifestPath);
    const cases = isRecord(manifest) && Array.isArray(manifest.cases) ? manifest.cases : [];
    const missingFiles: string[] = [];
    for (const entry of cases) {
      if (!isRecord(entry) || typeof entry.file !== "string") {
        missingFiles.push("<invalid-case-entry>");
        continue;
      }
      const fp = path.join(paths.tabletsDir, entry.file);
      if (!fs.existsSync(fp)) {
        missingFiles.push(entry.file);
      }
    }
    const ok = cases.length === 10 && missingFiles.length === 0;
    checks.push({
      name: "fixtures.tablets_manifest",
      passed: ok,
      skipped: false,
      detail: ok
        ? `verified ${cases.length} tablet cases and fixture files`
        : `cases=${cases.length}, missing=${JSON.stringify(missingFiles)}`,
      diffs: [],
    });
  } catch (err) {
    checks.push({
      name: "fixtures.tablets_manifest",
      passed: false,
      skipped: false,
      detail: err instanceof Error ? err.message : String(err),
      diffs: [],
    });
  }

  // 2. Waystone bricks + risky build summary
  try {
    const bricksDoc = readJson(paths.waystoneBricksPath);
    const riskyDoc = readJson(paths.riskySummaryPath);
    const bricks = isRecord(bricksDoc) && Array.isArray(bricksDoc.bricks) ? bricksDoc.bricks : [];
    const decoys = isRecord(bricksDoc) && Array.isArray(bricksDoc.decoys) ? bricksDoc.decoys : [];
    const riskyOk = isRecord(riskyDoc) && riskyDoc.game === "poe2" && riskyDoc.ok === true;
    const ok = bricks.length >= 12 && decoys.length > 0 && riskyOk;
    checks.push({
      name: "fixtures.builds",
      passed: ok,
      skipped: false,
      detail: `bricks=${bricks.length}, decoys=${decoys.length}, riskySummaryOk=${riskyOk}`,
      diffs: [],
    });
  } catch (err) {
    checks.push({
      name: "fixtures.builds",
      passed: false,
      skipped: false,
      detail: err instanceof Error ? err.message : String(err),
      diffs: [],
    });
  }

  // 3. Workloads: craft_cases.json, relic_pool_45.json, chaos_payloads.json
  try {
    const craftDoc = readJson(paths.craftCasesPath);
    const relicDoc = readJson(paths.relicPoolPath);
    const chaosDoc = readJson(paths.chaosPayloadsPath);

    const craftCases = isRecord(craftDoc) && Array.isArray(craftDoc.cases) ? craftDoc.cases : [];
    const relics = isRecord(relicDoc) && Array.isArray(relicDoc.relics) ? relicDoc.relics : [];
    const chaosCases = isRecord(chaosDoc) && Array.isArray(chaosDoc.cases) ? chaosDoc.cases : [];

    const badDyadic: string[] = [];
    for (const relic of relics) {
      if (!isRecord(relic)) {
        continue;
      }
      const width = typeof relic.width === "number" ? relic.width : 0;
      const height = typeof relic.height === "number" ? relic.height : 0;
      const score = typeof relic.score === "number" ? relic.score : 0;
      if (width * height === 3 && score % 3 !== 0) {
        badDyadic.push(String(relic.id));
      }
    }

    const chaosById = new Map<string, Record<string, unknown>>();
    for (const entry of chaosCases) {
      if (isRecord(entry) && typeof entry.id === "string") {
        chaosById.set(entry.id, entry);
      }
    }
    const c21Payload = chaosById.get("C21")?.payload;
    const c22Payload = chaosById.get("C22")?.payload;
    const c23Payload = chaosById.get("C23")?.payload;
    const tgCasesOk =
      isRecord(c21Payload) &&
      typeof c21Payload.rawProxyUrl === "string" &&
      c21Payload.rawProxyUrl.includes(":notaport") &&
      isRecord(c22Payload) &&
      typeof c22Payload.rawProxyUrl === "string" &&
      c22Payload.rawProxyUrl.includes(":99999") &&
      isRecord(c23Payload) &&
      typeof c23Payload.inlineInput === "string" &&
      [...c23Payload.inlineInput].length > 4096;

    const ok =
      craftCases.length === 3 &&
      relics.length === 45 &&
      badDyadic.length === 0 &&
      chaosCases.length >= 23 &&
      tgCasesOk;
    checks.push({
      name: "fixtures.workloads",
      passed: ok,
      skipped: false,
      detail: `craftCases=${craftCases.length}, relics=${relics.length}, badDyadic=${badDyadic.length}, chaosCases=${chaosCases.length}, tgCasesOk=${tgCasesOk}`,
      diffs: [],
    });
  } catch (err) {
    checks.push({
      name: "fixtures.workloads",
      passed: false,
      skipped: false,
      detail: err instanceof Error ? err.message : String(err),
      diffs: [],
    });
  }

  // 4. SSOT weights + Trade2 meta fixture directory + committed golden Oracle snapshots presence
  const weightsOk = fs.existsSync(paths.weightsGzPath);
  const metaOk =
    fs.existsSync(path.join(paths.metaFixtureDir, "intl_stats.json")) &&
    fs.existsSync(path.join(paths.driftedMetaDir, "intl_stats.json"));
  const snapshotsDoc = loadOracleSnapshots(paths.oracleSnapshotsPath);
  const missingSnapshots = missingOracleSnapshotKeys(snapshotsDoc);
  const snapshotsOk = snapshotsDoc !== null && missingSnapshots.length === 0;
  checks.push({
    name: "fixtures.ssot_and_meta_links",
    passed: weightsOk && metaOk && snapshotsOk,
    skipped: false,
    detail: `weightsGz=${weightsOk}, trade2Meta=${metaOk}, oracleSnapshots=${snapshotsOk}${missingSnapshots.length > 0 ? ` (missing=${missingSnapshots.length})` : ""}`,
    diffs: [],
  });

  return checks;
}

const PREFLIGHT_STDERR_HEAD_LINES = 8;
const PREFLIGHT_REBUILD_HINT = "rebuild it from poe2/ with `pnpm golden-parity`";

function headLines(text: string, max: number): string {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .slice(0, max)
    .join("\n");
}

/**
 * Every live check spawns the built CLI, so a build that cannot start (missing, or stale and
 * importing a module that is gone) would fail each of them with the same bare exit code. It is
 * probed once instead, and its own error is reported.
 */
export function preflightCandidate(
  paths: ParityPaths,
  candidate: ParityTarget = resolveCandidateTarget(paths),
): ParityCheckRecord | null {
  if (!candidate.ready) {
    return {
      name: "candidate.preflight",
      passed: false,
      skipped: false,
      detail: `${candidate.label}: the live suites did not run; ${PREFLIGHT_REBUILD_HINT}`,
      diffs: [],
    };
  }
  const res = runCommandSync(candidate.buildCommand(["--version"]), {
    cwd: paths.repoRoot,
    env: candidate.env,
    timeoutMs: 30_000,
  });
  if (res.exitCode === 0) {
    return null;
  }
  const output = res.stderr.trim().length > 0 ? res.stderr : (res.spawnError ?? res.stdout);
  return {
    name: "candidate.preflight",
    passed: false,
    skipped: false,
    detail: `${candidate.label} --version exited ${res.exitCode}, so the live suites did not run; ${PREFLIGHT_REBUILD_HINT}. stderr:\n${headLines(output, PREFLIGHT_STDERR_HEAD_LINES)}`,
    diffs: [],
  };
}

export async function runParitySuite(
  suite: ParitySuiteName,
  repoRootOrOptions?: string | ParityRunOptions,
): Promise<ParitySuiteReport> {
  const options: ParityRunOptions =
    typeof repoRootOrOptions === "string"
      ? { repoRoot: repoRootOrOptions }
      : (repoRootOrOptions ?? {});
  const repoRoot = options.repoRoot ?? discoverRepoRoot();
  const paths = resolveParityPaths(repoRoot, options.oracleDir);
  const checks: ParityCheckRecord[] = [];
  let oracleReady = resolveOracleTarget(paths, {
    recordOracle: options.recordOracle,
    oracleDir: options.oracleDir,
  }).ready;
  let candidateReady = resolveCandidateTarget(paths).ready;
  let gtSummary: GtConsistencySummary | undefined;

  if (suite === "fixtures" || suite === "all") {
    checks.push(...verifyGoldenFixtures(paths));
  }
  const gtDir =
    suite === "gt" || suite === "all"
      ? resolveGtFixturesDir(options.gtFixturesDir, options.env)
      : null;
  const runsCandidate =
    suite === "gates" || suite === "oracle" || suite === "all" || gtDir !== null;
  const preflight = runsCandidate ? preflightCandidate(paths) : null;
  if (preflight !== null) {
    checks.push(preflight);
    candidateReady = false;
  }
  const live = runsCandidate && preflight === null;
  if (live && (suite === "gates" || suite === "all")) {
    const gates = await runGatesVerification(paths, options);
    candidateReady = gates.candidateReady;
    checks.push(...gates.checks);
  }
  if (live && (suite === "oracle" || suite === "all")) {
    const oracleRes = await runOracleParity(paths, options);
    oracleReady = oracleRes.oracleReady;
    candidateReady = oracleRes.candidateReady;
    checks.push(...oracleRes.checks);
  }
  if (suite === "gt" || suite === "all") {
    if (gtDir === null) {
      checks.push({
        name: "gt.trilingual_fixtures",
        passed: true,
        skipped: true,
        detail:
          "Skipped external GT fixtures batch (pass --gt-fixtures-dir <dir> or set POB2_GT_FIXTURES_DIR)",
        diffs: [],
      });
    } else if (live) {
      const gtRes = await runGtFixturesVerification(paths, gtDir, options);
      candidateReady = gtRes.candidateReady;
      checks.push(...gtRes.checks);
      gtSummary = gtRes.summary;
    }
  }

  const passedCount = checks.filter((c) => c.passed && !c.skipped).length;
  const skippedCount = checks.filter((c) => c.skipped).length;
  const failedCount = checks.filter((c) => !c.passed).length;

  return {
    suite,
    ok: failedCount === 0,
    oracleReady,
    candidateReady,
    passedCount,
    failedCount,
    skippedCount,
    checks,
    ...(gtSummary !== undefined ? { gtSummary } : {}),
  };
}

interface ParityCliArgs {
  readonly suite: ParitySuiteName;
  readonly root: string;
  readonly gtFixturesDir?: string | undefined;
  readonly engineDir?: string | undefined;
  readonly recordOracle: boolean;
  readonly oracleDir?: string | undefined;
  readonly json: boolean;
  readonly help: boolean;
}

function readOptionValue(
  argv: readonly string[],
  idx: number,
  flag: string,
): { val: string; step: number } {
  const token = argv[idx] ?? "";
  const eqIdx = token.indexOf("=");
  if (eqIdx >= 0) {
    const val = token.slice(eqIdx + 1).trim();
    if (val.length === 0) {
      throw new Error(`Missing value after ${flag}=`);
    }
    return { val, step: 0 };
  }
  const next = argv[idx + 1];
  if (next === undefined || next.startsWith("-")) {
    throw new Error(`Missing value after ${flag}`);
  }
  return { val: next, step: 1 };
}

function parseArgs(argv: readonly string[]): ParityCliArgs {
  let suite: ParitySuiteName = "fixtures";
  let root = discoverRepoRoot();
  let gtFixturesDir: string | undefined;
  let engineDir: string | undefined;
  let recordOracle = false;
  let oracleDir: string | undefined;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--record-oracle") {
      recordOracle = true;
    } else if (arg === "--suite" || arg.startsWith("--suite=")) {
      const { val, step } = readOptionValue(argv, i, "--suite");
      if (!isParitySuiteName(val) || !VALID_SUITES.has(val)) {
        throw new Error(`Invalid --suite value '${val}' (expected fixtures|gates|oracle|gt|all)`);
      }
      suite = val;
      i += step;
    } else if (arg === "--root" || arg.startsWith("--root=")) {
      const { val, step } = readOptionValue(argv, i, "--root");
      root = path.resolve(val);
      i += step;
    } else if (arg === "--gt-fixtures-dir" || arg.startsWith("--gt-fixtures-dir=")) {
      const { val, step } = readOptionValue(argv, i, "--gt-fixtures-dir");
      gtFixturesDir = path.resolve(val);
      i += step;
    } else if (arg === "--engine-dir" || arg.startsWith("--engine-dir=")) {
      const { val, step } = readOptionValue(argv, i, "--engine-dir");
      engineDir = path.resolve(val);
      i += step;
    } else if (arg === "--oracle-dir" || arg.startsWith("--oracle-dir=")) {
      const { val, step } = readOptionValue(argv, i, "--oracle-dir");
      oracleDir = path.resolve(val);
      i += step;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { suite, root, gtFixturesDir, engineDir, recordOracle, oracleDir, json, help };
}

export async function runParityCli(argv: readonly string[]): Promise<number> {
  let args: ParityCliArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`golden-parity argument error: ${msg}`);
    return 1;
  }

  if (args.help) {
    console.log(
      "Usage: golden-parity [--suite fixtures|gates|oracle|gt|all] [--root <dir>] [--gt-fixtures-dir <dir>] [--engine-dir <dir>] [--record-oracle --oracle-dir <dir>] [--json] [--help]",
    );
    return 0;
  }

  const report = await runParitySuite(args.suite, {
    repoRoot: args.root,
    gtFixturesDir: args.gtFixturesDir,
    engineDir: args.engineDir,
    recordOracle: args.recordOracle,
    oracleDir: args.oracleDir,
  });
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const check of report.checks) {
      const tag = check.skipped ? "SKIP" : check.passed ? "PASS" : "FAIL";
      console.log(`[${tag}] ${check.name}: ${check.detail}`);
    }
    console.log(
      `GOLDEN-PARITY (${report.suite}): passed=${report.passedCount} skipped=${report.skippedCount} failed=${report.failedCount}`,
    );
  }

  return report.ok ? 0 : 1;
}

const isMainEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  void runParityCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
