// SPDX-License-Identifier: GPL-3.0-only
export {
  compareCommandResults,
  compareJsonValues,
  compareParityJson,
  sameKeySet,
  type TabletInspectExpected,
  validateEnvelope,
  validateGteRegex,
  validateTabletInspectOutput,
  validateTabletRegexOutput,
  validateWaystoneRegexOutput,
} from "./comparator.js";
export { runGatesVerification } from "./gates/runner.js";
export {
  runGate3WaystoneChineseCheck,
  runStage3LiveWhatIfNoOpCheck,
  runStage3NoBuildSlotCheck,
  runStage3SetupCheck,
  type Stage3SetupCheckResult,
} from "./gates/stage3.js";
export { runGtFixturesVerification } from "./gt_fixtures_runner.js";
export { runOracleParity } from "./oracle/parity.js";
export {
  createSnapshotEntryFromResult,
  getOracleSnapshotResult,
  loadOracleSnapshots,
  missingOracleSnapshotKeys,
  type OracleSnapshotEntry,
  type OracleSnapshotKey,
  type OracleSnapshotsFile,
  REQUIRED_ORACLE_SNAPSHOT_KEYS,
  snapshotEntryToRunResult,
  writeOracleSnapshots,
} from "./oracle/snapshots.js";
export {
  buildTargetEnv,
  createTempWorkDir,
  discoverEngineDir,
  discoverRepoRoot,
  hasRegisteredCommand,
  parseJsonStdout,
  probeCandidateCommands,
  removeDirSafe,
  resolveCandidateTarget,
  resolveGtFixturesDir,
  resolveLiveExternalOracleTarget,
  resolveOracleTarget,
  resolveParityPaths,
  runCommandAsync,
  runCommandSync,
  runWithConcurrency,
} from "./oracle/targets.js";
export {
  preflightCandidate,
  runParityCli,
  runParitySuite,
  verifyGoldenFixtures,
} from "./run_parity.js";
export {
  type CommandRunResult,
  type CommandSpec,
  type CompareOptions,
  DEFAULT_VOLATILE_KEYS,
  DPS_TOLERANCE_RATIO,
  GOLDEN_PRIMARY_DPS,
  type GtConsistencySummary,
  type NumericTolerance,
  type ParityCheckRecord,
  type ParityComparisonResult,
  type ParityDiff,
  type ParityPaths,
  type ParityRunOptions,
  type ParitySuiteName,
  type ParitySuiteReport,
  type ParityTarget,
  type ParityTrackId,
  type RegisteredCommandsMap,
} from "./types.js";
