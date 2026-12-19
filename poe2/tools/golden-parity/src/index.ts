// SPDX-License-Identifier: GPL-3.0-only
export {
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
  runStage3SetupCheck,
  type Stage3SetupCheckResult,
} from "./gates/stage3.js";
export { runGtFixturesVerification } from "./gt_fixtures_runner.js";
export {
  buildTargetEnv,
  createTempWorkDir,
  discoverRepoRoot,
  hasRegisteredCommand,
  parseJsonStdout,
  probeCandidateCommands,
  removeDirSafe,
  resolveCandidateTarget,
  resolveGtFixturesDir,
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
export type {
  CommandRunResult,
  CommandSpec,
  GtConsistencySummary,
  ParityCheckRecord,
  ParityPaths,
  ParityRunOptions,
  ParitySuiteName,
  ParitySuiteReport,
  ParityTarget,
  RegisteredCommandsMap,
} from "./types.js";
