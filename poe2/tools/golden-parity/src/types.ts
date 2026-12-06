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

export type TighteningId =
  | "TG-TS1"
  | "TG-TS2"
  | "TG-TS3"
  | "TG-TS4"
  | "TG-TS5"
  | "TG-TS6"
  | "TG-TS7"
  | "TG-TS8"
  | "TG-TS9"
  | "TG-TS10"
  | "TG-TS11"
  | "34-B1"
  | "34-B2"
  | "34-B3"
  | "34-B4"
  | "34-B5"
  | "34-B6";

/**
 * Declares an intentional TS hardening contract (`#TG-TS1 ~ #TG-TS11`) or empirical bugfix
 * improvement (`#34-B1 ~ #34-B6`) where the TypeScript CLI intentionally diverges from the
 * frozen Python Oracle so parity validates the improved TS invariant without false regressions.
 */
export interface IntentionalTighteningRule {
  readonly id: TighteningId;
  readonly oracleExitCode: number;
  readonly candidateExitCode: number;
  readonly expectedCandidateCodes: readonly string[];
  readonly candidateExpectOk?: boolean;
  readonly requireZeroEchoOf?: string;
  readonly assertCandidate?: (candidate: CommandRunResult) => readonly string[];
  readonly description: string;
}

export const INTENTIONAL_TIGHTENING_RULES = {
  TG_TS11_TS_ONLY_COMMANDS: {
    id: "TG-TS11",
    // The frozen Python has no `knowledge`, `verify`, `ablate`, `craft omens` or
    // `craft base-price`; where it answers "unknown command" the TS track defines
    // the contract, so the fixture pins the TS side instead of the oracle's exit.
    oracleExitCode: 1,
    candidateExitCode: 0,
    expectedCandidateCodes: [],
    candidateExpectOk: true,
    description:
      "TS-only surfaces keep their documented envelopes: verify exits 0 with expectation.met=false on a failed prediction (only --fail-on-mismatch exits 1), ablate fails with POE2-ABLATE-INCOMPLETE when it skips over half its candidates, knowledge audit --strict exits 1 with an ok:false envelope, memory is never a fact source, craft omens always names a reason for an unmodelled omen, and craft base-price reports a status instead of an estimated price.",
  },
  TG_TS1_INLINE_INPUT_GUARD: {
    id: "TG-TS1",
    oracleExitCode: 0,
    candidateExitCode: 1,
    expectedCandidateCodes: ["POE2-INPUT-TOO-LARGE"],
    description:
      "Reject >4,096-char bare inline CLI inputs with POE2-INPUT-TOO-LARGE (exit 1) and zero input echo.",
  },
  TG_TS2_SANDBOX_AND_PRECHECK: {
    id: "TG-TS2",
    oracleExitCode: 0,
    candidateExitCode: 1,
    expectedCandidateCodes: ["POE2-RUNTIME-DIR-PERMISSION", "POE2-BOOTSTRAP-PRECHECK-FAILED"],
    description:
      "Emit structured POB2_RUNTIME_DIR permission escape guidance or 5s bootstrap precheck failure.",
  },
  TG_TS3_NO_OP_FAIL_FAST: {
    id: "TG-TS3",
    oracleExitCode: 0,
    candidateExitCode: 1,
    expectedCandidateCodes: ["POE2-NO-OP"],
    description:
      "Fail-fast exit 1 (POE2-NO-OP) on silent no-op what-if mutations such as empty ops or set_skill_weapon_set noOp:true.",
  },
  EMPIRICAL_34_B1_CN_NUMERIC_TIERS: {
    id: "34-B1",
    oracleExitCode: 0,
    candidateExitCode: 0,
    expectedCandidateCodes: [],
    candidateExpectOk: true,
    description:
      "Resolve Simplified Chinese numeric rolls (44%/97%/174%) to distinct real modId/displayTier values instead of collapsing to T1.",
  },
  EMPIRICAL_34_B2_CN_TENCENT_PREFIX: {
    id: "34-B2",
    oracleExitCode: 0,
    candidateExitCode: 0,
    expectedCandidateCodes: [],
    candidateExpectOk: true,
    description:
      "Normalize Tencent CN / TW local modifier prefixes (该装备的/此物品的) instead of emitting Unresolved_0.",
  },
  EMPIRICAL_34_B3_STALE_BASE_WARNING: {
    id: "34-B3",
    oracleExitCode: 0,
    candidateExitCode: 0,
    expectedCandidateCodes: [],
    candidateExpectOk: true,
    description:
      "Emit structured stale-base warning (STALE_BASE_PREFIX) for deprecated PoE2 0.1 Expert/Advanced bases.",
  },
  EMPIRICAL_34_B6_OFFICIAL_TABLET_BASES: {
    id: "34-B6",
    oracleExitCode: 1,
    candidateExitCode: 0,
    expectedCandidateCodes: [],
    candidateExpectOk: true,
    description:
      "Resolve official CN/TW localized Map Device Tablet bases (e.g. 驱灵仪式石板) natively instead of POE2-UNKNOWN-BASE.",
  },
} as const satisfies Readonly<Record<string, IntentionalTighteningRule>>;

export interface CompareOptions {
  readonly ignoreKeys?: ReadonlySet<string>;
  readonly defaultNumericAbsTol?: number;
  readonly pathTolerances?: Readonly<Record<string, NumericTolerance>>;
  readonly allowExtraInCandidate?: boolean;
  readonly intentionalTightening?: IntentionalTighteningRule;
}

export interface ParityDiff {
  readonly path: string;
  readonly kind:
    | "missing_in_candidate"
    | "extra_in_candidate"
    | "type_mismatch"
    | "value_mismatch"
    | "array_length_mismatch"
    | "exit_code_mismatch"
    | "tightening_violation";
  readonly oracleValue: unknown;
  readonly candidateValue: unknown;
  readonly detail: string;
}

export interface ParityComparisonResult {
  readonly passed: boolean;
  readonly diffs: readonly ParityDiff[];
  readonly tighteningApplied?: TighteningId;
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
