// SPDX-License-Identifier: GPL-3.0-only
export type ParityTrackId = "oracle" | "candidate";

export type ParitySuiteName = "fixtures" | "smoke" | "gates" | "oracle" | "gt" | "all";

export interface CommandSpec {
  readonly bin: string;
  readonly args: readonly string[];
}

export interface CommandRunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly elapsedMs: number;
  readonly json: unknown;
  readonly jsonError: string | null;
  readonly spawnError: string | null;
}

export interface ParityPaths {
  readonly repoRoot: string;
  readonly pythonOracleDir: string;
  readonly oracleSnapshotsPath: string;
  readonly tsCandidateDir: string;
  readonly poe2AssetsDir: string;
  readonly poe2LuaDir: string;
  readonly poe2DataDir: string;
  readonly weightsGzPath: string;
  readonly metaFixtureDir: string;
  readonly driftedMetaDir: string;
  readonly fixturesDir: string;
  readonly buildsDir: string;
  readonly tabletsDir: string;
  readonly tabletsManifestPath: string;
  readonly riskySummaryPath: string;
  readonly waystoneBricksPath: string;
  readonly workloadsDir: string;
  readonly craftCasesPath: string;
  readonly relicPoolPath: string;
  readonly chaosPayloadsPath: string;
}

export interface ParityTarget {
  readonly id: ParityTrackId;
  readonly label: string;
  readonly ready: boolean;
  readonly runtimeDir: string;
  readonly env: Readonly<Record<string, string>>;
  readonly buildCommand: (cliArgs: readonly string[]) => CommandSpec;
}

export interface NumericTolerance {
  readonly abs?: number;
  readonly rel?: number;
}

export interface CompareOptions {
  readonly ignoreKeys?: ReadonlySet<string>;
  readonly defaultNumericAbsTol?: number;
  readonly pathTolerances?: Readonly<Record<string, NumericTolerance>>;
  readonly allowExtraInCandidate?: boolean;
}

export interface ParityDiff {
  readonly path: string;
  readonly kind:
    | "missing_in_candidate"
    | "extra_in_candidate"
    | "type_mismatch"
    | "value_mismatch"
    | "array_length_mismatch"
    | "exit_code_mismatch";
  readonly oracleValue: unknown;
  readonly candidateValue: unknown;
  readonly detail: string;
}

export interface ParityComparisonResult {
  readonly passed: boolean;
  readonly diffs: readonly ParityDiff[];
}

export interface ParityCheckRecord {
  readonly name: string;
  readonly passed: boolean;
  readonly skipped: boolean;
  readonly detail: string;
  readonly diffs: readonly ParityDiff[];
}

export interface GtConsistencySummary {
  readonly fixturesDir: string;
  readonly totalFiles: number;
  readonly craftInspectOk: number;
  readonly craftInspectStructuredErrors: number;
  readonly unhandledCrashes: number;
  readonly cnOfficialTabletsTotal: number;
  readonly cnOfficialTabletsOk: number;
  readonly twOfficialTabletsTotal: number;
  readonly twOfficialTabletsOk: number;
  readonly tabletInspectTotal: number;
  readonly tabletInspectOk: number;
  readonly trilingualGroupsTotal: number;
  readonly trilingualGroupsConsistent: number;
  readonly trilingualMismatches: readonly string[];
  readonly itemInspectChecked: number;
  readonly itemInspectOk: number;
}

export interface ParitySuiteReport {
  readonly suite: ParitySuiteName;
  readonly ok: boolean;
  readonly oracleReady: boolean;
  readonly candidateReady: boolean;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly skippedCount: number;
  readonly checks: readonly ParityCheckRecord[];
  readonly gtSummary?: GtConsistencySummary;
}

export interface ParityRunOptions {
  readonly repoRoot?: string | undefined;
  readonly gtFixturesDir?: string | undefined;
  readonly engineDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly concurrency?: number | undefined;
  readonly recordOracle?: boolean | undefined;
  readonly oracleDir?: string | undefined;
}

export type RegisteredCommandsMap = ReadonlyMap<string, ReadonlySet<string>>;

export const DEFAULT_VOLATILE_KEYS: ReadonlySet<string> = new Set([
  "pid",
  "started_at",
  "elapsedMs",
  "stateFile",
  "benchElapsedMs",
  "usPerIter",
  "runtimeDir",
]);

export const GOLDEN_PRIMARY_DPS = 123_729.4658;
export const DPS_TOLERANCE_RATIO = 0.001;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
