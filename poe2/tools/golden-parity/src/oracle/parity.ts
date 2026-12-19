// SPDX-License-Identifier: GPL-3.0-only
import { compareCommandResults, compareParityJson, validateEnvelope } from "../comparator.js";
import {
  type CommandRunResult,
  isRecord,
  type ParityCheckRecord,
  type ParityPaths,
  type ParityRunOptions,
  type ParityTarget,
  type RegisteredCommandsMap,
} from "../types.js";
import { maskProductVersionField, normalizeVersionOutput } from "./normalizers.js";
import {
  createSnapshotEntryFromResult,
  getOracleSnapshotResult,
  loadOracleSnapshots,
  type OracleSnapshotEntry,
  type OracleSnapshotKey,
  writeOracleSnapshots,
} from "./snapshots.js";
import {
  hasRegisteredCommand,
  probeCandidateCommands,
  resolveCandidateTarget,
  resolveOracleTarget,
  runCommandAsync,
} from "./targets.js";

type OracleResultProvider = (
  key: OracleSnapshotKey,
  label: string,
  args: readonly string[],
  timeoutMs?: number,
) => Promise<CommandRunResult>;

async function runBoth(
  paths: ParityPaths,
  getOracle: OracleResultProvider,
  candidate: ParityTarget,
  key: OracleSnapshotKey,
  label: string,
  args: readonly string[],
  timeoutMs = 30_000,
): Promise<{ readonly oracleRes: CommandRunResult; readonly candRes: CommandRunResult }> {
  const [oracleRes, candRes] = await Promise.all([
    getOracle(key, label, args, timeoutMs),
    runCommandAsync(candidate.buildCommand(args), {
      cwd: paths.repoRoot,
      env: candidate.env,
      timeoutMs,
    }),
  ]);
  return { oracleRes, candRes };
}

async function runMetaDiffs(
  paths: ParityPaths,
  getOracle: OracleResultProvider,
  candidate: ParityTarget,
): Promise<ParityCheckRecord[]> {
  const checks: ParityCheckRecord[] = [];

  // 1. --version --json
  const ver = await runBoth(paths, getOracle, candidate, "oracle.version", "--version --json", [
    "--version",
    "--json",
  ]);
  const verEnvErrs = validateEnvelope(ver.candRes.json, true);
  const verCmp = compareParityJson(
    normalizeVersionOutput(ver.oracleRes.stdout, ver.oracleRes.json),
    normalizeVersionOutput(ver.candRes.stdout, ver.candRes.json),
  );
  checks.push({
    name: "oracle.version",
    passed:
      ver.oracleRes.exitCode === 0 &&
      ver.candRes.exitCode === 0 &&
      verEnvErrs.length === 0 &&
      verCmp.passed,
    skipped: false,
    detail:
      verCmp.passed && verEnvErrs.length === 0
        ? "Golden Oracle snapshot vs TS Candidate --version matched (TS JSON envelope valid)"
        : [...verEnvErrs, ...verCmp.diffs.map((d) => d.detail)].join(" | "),
    diffs: verCmp.diffs,
  });

  // 2. about --json
  const about = await runBoth(paths, getOracle, candidate, "oracle.about", "about --json", [
    "about",
    "--json",
  ]);
  const aboutCmp = compareCommandResults(
    { ...about.oracleRes, json: maskProductVersionField(about.oracleRes.json) },
    { ...about.candRes, json: maskProductVersionField(about.candRes.json) },
  );
  checks.push({
    name: "oracle.about",
    passed: aboutCmp.passed,
    skipped: false,
    detail: aboutCmp.passed
      ? "exact Golden Oracle snapshot vs TS Candidate parity on about --json"
      : aboutCmp.diffs.map((d) => d.detail).join(" | "),
    diffs: aboutCmp.diffs,
  });

  return checks;
}

async function runRebalanceDiffs(
  paths: ParityPaths,
  getOracle: OracleResultProvider,
  candidate: ParityTarget,
): Promise<ParityCheckRecord[]> {
  const checks: ParityCheckRecord[] = [];

  // 3. fix-gaps offline contract parity
  const [pyHelp, tsFix] = await Promise.all([
    getOracle("oracle.fix_gaps_help", "fix-gaps --help", ["fix-gaps", "--help"], 20_000),
    runCommandAsync(
      candidate.buildCommand(["fix-gaps", "--build-summary", paths.riskySummaryPath, "--json"]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
    ),
  ]);
  const fixPolicy = isRecord(tsFix.json) ? tsFix.json.policy : null;
  const fixAuditPolicy =
    isRecord(tsFix.json) && isRecord(tsFix.json.resistanceAuditAfter)
      ? tsFix.json.resistanceAuditAfter.policy
      : null;
  const fixOk =
    pyHelp.exitCode === 0 &&
    tsFix.exitCode === 0 &&
    validateEnvelope(tsFix.json, true).length === 0 &&
    fixPolicy === "cap_plus_overcap_buffer_no_equalization" &&
    fixAuditPolicy === "cap_plus_overcap_buffer_no_equalization";
  checks.push({
    name: "oracle.fix_gaps",
    passed: fixOk,
    skipped: false,
    detail: fixOk
      ? "verified fix-gaps surface + TS offline --build-summary policy=cap_plus_overcap_buffer_no_equalization"
      : `oracleHelpExit=${pyHelp.exitCode}, tsExit=${tsFix.exitCode}, policy=${String(fixPolicy)}`,
    diffs: [],
  });

  return checks;
}

async function runMountedOptionalCommandDiffs(
  paths: ParityPaths,
  getOracle: OracleResultProvider,
  candidate: ParityTarget,
  registered: RegisteredCommandsMap,
): Promise<ParityCheckRecord[]> {
  const checks: ParityCheckRecord[] = [];

  // 4. trade link --json
  if (!hasRegisteredCommand(registered, "trade", "link")) {
    checks.push({
      name: "oracle.trade_link",
      passed: false,
      skipped: false,
      detail: "Failed oracle.trade_link: 'trade link' subcommand not mounted on Candidate",
      diffs: [],
    });
  } else {
    const statusProbe = await runBoth(
      paths,
      getOracle,
      candidate,
      "oracle.trade_link_status",
      "trade link --slot Helmet --status available --json",
      ["trade", "link", "--slot", "Helmet", "--status", "available", "--json"],
    );
    const cookieRes = await runCommandAsync(
      candidate.buildCommand([
        "trade",
        "link",
        "--slot",
        "Helmet",
        "--cookie",
        "ORACLE_TEST_SECRET_999",
        "--json",
      ]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
    );
    const helpBoth = await runBoth(
      paths,
      getOracle,
      candidate,
      "oracle.trade_link_help",
      "trade link --help",
      ["trade", "link", "--help"],
    );
    const statusBlockedBoth =
      statusProbe.oracleRes.exitCode !== 0 &&
      statusProbe.candRes.exitCode === 1 &&
      isRecord(statusProbe.candRes.json) &&
      statusProbe.candRes.json.ok === false;
    const cookieBlocked =
      cookieRes.exitCode === 1 &&
      isRecord(cookieRes.json) &&
      cookieRes.json.code === "POE2-COOKIE-LEAK-BLOCK" &&
      !cookieRes.stdout.includes("ORACLE_TEST_SECRET_999") &&
      !cookieRes.stderr.includes("ORACLE_TEST_SECRET_999");
    const helpOk =
      helpBoth.oracleRes.exitCode === 0 &&
      helpBoth.candRes.exitCode === 0 &&
      !helpBoth.candRes.stdout.includes("--status");
    const ok = statusBlockedBoth && cookieBlocked && helpOk;
    checks.push({
      name: "oracle.trade_link",
      passed: ok,
      skipped: false,
      detail: ok
        ? "verified trade link parity: both tracks reject --status (securable hard-lock), TS blocks --cookie with zero leak"
        : `statusBlockedBoth=${statusBlockedBoth}, cookieBlocked=${cookieBlocked}, helpOk=${helpOk}`,
      diffs: [],
    });
  }

  return checks;
}

export async function runOracleParity(
  paths: ParityPaths,
  options: ParityRunOptions = {},
): Promise<{
  readonly oracleReady: boolean;
  readonly candidateReady: boolean;
  readonly checks: ParityCheckRecord[];
}> {
  const recordMode = options.recordOracle === true;
  const oracle = resolveOracleTarget(paths, {
    recordOracle: recordMode,
    oracleDir: options.oracleDir,
  });
  const candidate = resolveCandidateTarget(paths);

  if (!oracle.ready || !candidate.ready) {
    return {
      oracleReady: oracle.ready,
      candidateReady: candidate.ready,
      checks: [
        {
          name: "oracle.diff_suite",
          passed: false,
          skipped: false,
          detail: `Golden Oracle parity unavailable (oracleReady=${oracle.ready}, candidateReady=${candidate.ready}, mode=${recordMode ? "record-oracle" : "snapshots"})`,
          diffs: [],
        },
      ],
    };
  }

  const existingSnapshots = loadOracleSnapshots(paths.oracleSnapshotsPath);
  const recordedEntries: Record<string, OracleSnapshotEntry> = {
    ...(existingSnapshots?.entries ?? {}),
  };

  const getOracle: OracleResultProvider = async (key, label, args, timeoutMs = 30_000) => {
    if (!recordMode) {
      return getOracleSnapshotResult(existingSnapshots, key);
    }
    const res = await runCommandAsync(oracle.buildCommand(args), {
      cwd: paths.repoRoot,
      env: oracle.env,
      timeoutMs,
    });
    recordedEntries[key] = createSnapshotEntryFromResult(label, res);
    return res;
  };

  const registered = probeCandidateCommands(candidate, paths.repoRoot);
  const checks: ParityCheckRecord[] = [];
  checks.push(...(await runMetaDiffs(paths, getOracle, candidate)));
  checks.push(...(await runRebalanceDiffs(paths, getOracle, candidate)));
  checks.push(...(await runMountedOptionalCommandDiffs(paths, getOracle, candidate, registered)));
  if (recordMode) {
    writeOracleSnapshots(paths.oracleSnapshotsPath, {
      schemaVersion: 1,
      source: "frozen-python-oracle-phase1",
      recordedAt: new Date().toISOString().slice(0, 10),
      entries: recordedEntries,
    });
  }
  return { oracleReady: true, candidateReady: true, checks };
}
