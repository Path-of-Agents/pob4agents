// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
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
import {
  maskProductVersionField,
  normalizeCraftInspect,
  normalizeCraftOdds,
  normalizeCraftPlan,
  normalizeGroundOutput,
  normalizeSpiritPack,
  normalizeVersionOutput,
} from "./normalizers.js";
import {
  createSnapshotEntryFromResult,
  getOracleSnapshotResult,
  loadOracleSnapshots,
  type OracleSnapshotEntry,
  type OracleSnapshotKey,
  writeOracleSnapshots,
} from "./snapshots.js";
import {
  createTempWorkDir,
  hasRegisteredCommand,
  probeCandidateCommands,
  removeDirSafe,
  resolveCandidateTarget,
  resolveOracleTarget,
  runCommandAsync,
} from "./targets.js";
import { type OracleResultProvider, runTighteningAndEmpiricalDiffs } from "./tightenings.js";

const SAMPLE_EN_RARE_BOW = [
  "Item Class: Bow",
  "Rarity: Rare",
  "Rare Bow",
  "Warmonger Bow",
  "--------",
  "Item Level: 82",
  "--------",
  "144% increased Physical Damage",
  "Adds 26 to 44 Physical Damage",
  "15% increased Attack Speed",
  "+3% to Critical Hit Chance",
  "",
].join("\n");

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

/**
 * CONTRACT.md §7 #TG-TS15: frozen Phase 1 oracle craft snapshots were recorded on PoE2 0.5.5,
 * while TS targets PoE2 1.0.0 with identical solver math. Fail closed unless oracle="0.5.5"
 * and candidate="1.0.0", then align the normalized patch field before structural comparison.
 */
function alignCraftPatchForParity(
  oracleNorm: Record<string, unknown> | null,
  candNorm: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (
    oracleNorm !== null &&
    candNorm !== null &&
    oracleNorm.patch === "0.5.5" &&
    candNorm.patch === "1.0.0"
  ) {
    return { ...oracleNorm, patch: "1.0.0" };
  }
  return oracleNorm;
}

/**
 * CONTRACT.md §7 #TG-TS16: frozen Phase 1 oracle `ground spirit --json` snapshot was recorded
 * when bundled `mechanics_facts.json` cards and top-level `patch` carried `"0.5.5"`. After
 * verifying all SSOT cards to `"1.0.0"` and aligning top-level `patch` to `"1.0.0"`, fail closed
 * unless `oracle="0.5.5"` and `candidate="1.0.0"` (for top-level `patch` and each paired card
 * with identical `slug`), then align before comparison.
 */
function alignGroundPatchVerifiedForParity(
  oracleNorm: Record<string, unknown> | null,
  candNorm: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (oracleNorm === null || candNorm === null) {
    return oracleNorm;
  }
  const oCards = Array.isArray(oracleNorm.cards) ? oracleNorm.cards : null;
  const cCards = Array.isArray(candNorm.cards) ? candNorm.cards : null;
  if (oCards === null || cCards === null || oCards.length !== cCards.length) {
    return oracleNorm;
  }
  const alignedPatch =
    oracleNorm.patch === "0.5.5" && candNorm.patch === "1.0.0" ? "1.0.0" : oracleNorm.patch;
  const alignedCards = oCards.map((oItem, idx) => {
    const cItem = cCards[idx];
    if (
      isRecord(oItem) &&
      isRecord(cItem) &&
      typeof oItem.slug === "string" &&
      oItem.slug === cItem.slug &&
      oItem.patchVerified === "0.5.5" &&
      cItem.patchVerified === "1.0.0"
    ) {
      return { ...oItem, patchVerified: "1.0.0" };
    }
    return oItem;
  });
  return { ...oracleNorm, patch: alignedPatch, cards: alignedCards };
}

async function runMetaAndCraftDiffs(
  paths: ParityPaths,
  getOracle: OracleResultProvider,
  candidate: ParityTarget,
  tmpDir: string,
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

  // 3. craft inspect --json
  const bowFile = path.join(tmpDir, "en_rare_bow.txt");
  fs.writeFileSync(bowFile, SAMPLE_EN_RARE_BOW, "utf8");
  const ci = await runBoth(
    paths,
    getOracle,
    candidate,
    "oracle.craft_inspect",
    "craft inspect --file <en_rare_bow> --json",
    ["craft", "inspect", "--file", bowFile, "--json"],
  );
  const ciOracleNorm = normalizeCraftInspect(ci.oracleRes.json);
  const ciCandNorm = normalizeCraftInspect(ci.candRes.json);
  const ciCmp = compareParityJson(alignCraftPatchForParity(ciOracleNorm, ciCandNorm), ciCandNorm);
  checks.push({
    name: "oracle.craft_inspect",
    passed: ci.oracleRes.exitCode === 0 && ci.candRes.exitCode === 0 && ciCmp.passed,
    skipped: false,
    detail: ciCmp.passed
      ? "exact Golden Oracle snapshot vs TS Candidate parity on craft inspect (4 mods + whittlingPreview)"
      : ciCmp.diffs
          .slice(0, 4)
          .map((d) => `${d.path}: ${d.detail}`)
          .join(" | "),
    diffs: ciCmp.diffs,
  });

  // 4. craft odds --json
  const odds = await runBoth(
    paths,
    getOracle,
    candidate,
    "oracle.craft_odds",
    "craft odds --base Attuned Wand --ilvl 82 --want T2 Spell Damage --lever Exalted Orb --json",
    [
      "craft",
      "odds",
      "--base",
      "Attuned Wand",
      "--ilvl",
      "82",
      "--want",
      "T2 Spell Damage",
      "--lever",
      "Exalted Orb",
      "--json",
    ],
  );
  const oddsOracleNorm = normalizeCraftOdds(odds.oracleRes.json);
  const oddsCandNorm = normalizeCraftOdds(odds.candRes.json);
  const oddsCmp = compareParityJson(
    alignCraftPatchForParity(oddsOracleNorm, oddsCandNorm),
    oddsCandNorm,
    { defaultNumericAbsTol: 1e-5 },
  );
  checks.push({
    name: "oracle.craft_odds",
    passed: odds.oracleRes.exitCode === 0 && odds.candRes.exitCode === 0 && oddsCmp.passed,
    skipped: false,
    detail: oddsCmp.passed
      ? "exact Golden Oracle snapshot vs TS Candidate parity on craft odds (T2 Spell Damage, Exalted Orb)"
      : oddsCmp.diffs
          .slice(0, 4)
          .map((d) => `${d.path}: ${d.detail}`)
          .join(" | "),
    diffs: oddsCmp.diffs,
  });

  // 5. craft plan --json
  const plan = await runBoth(
    paths,
    getOracle,
    candidate,
    "oracle.craft_plan",
    "craft plan --base Attuned Wand --ilvl 82 --want T2 Spell Damage --json",
    [
      "craft",
      "plan",
      "--base",
      "Attuned Wand",
      "--ilvl",
      "82",
      "--want",
      "T2 Spell Damage",
      "--json",
    ],
    45_000,
  );
  const planOracleNorm = normalizeCraftPlan(plan.oracleRes.json);
  const planCandNorm = normalizeCraftPlan(plan.candRes.json);
  const planCmp = compareParityJson(
    alignCraftPatchForParity(planOracleNorm, planCandNorm),
    planCandNorm,
    {
      defaultNumericAbsTol: 1e-4,
      pathTolerances: {
        "$.expectedCostEx": { rel: 0.2 },
        "$.p50CostEx": { rel: 0.25 },
        "$.p80CostEx": { rel: 0.25 },
        "$.p95CostEx": { rel: 0.3 },
        "$.restartRate": { abs: 0.05 },
        "$.candidateActions[0].expectedCostPerHitEx": { abs: 0.1 },
        "$.candidateActions[1].expectedCostPerHitEx": { abs: 0.1 },
        "$.candidateActions[2].expectedCostPerHitEx": { abs: 0.1 },
        "$.candidateActions[3].expectedCostPerHitEx": { abs: 0.1 },
      },
    },
  );
  checks.push({
    name: "oracle.craft_plan",
    passed: plan.oracleRes.exitCode === 0 && plan.candRes.exitCode === 0 && planCmp.passed,
    skipped: false,
    detail: planCmp.passed
      ? "Golden Oracle snapshot vs TS Candidate parity on craft plan (exact Bellman states/iters/policy + MC bounds)"
      : planCmp.diffs
          .slice(0, 4)
          .map((d) => `${d.path}: ${d.detail}`)
          .join(" | "),
    diffs: planCmp.diffs,
  });

  return checks;
}

async function runRebalanceDiffs(
  paths: ParityPaths,
  getOracle: OracleResultProvider,
  candidate: ParityTarget,
): Promise<ParityCheckRecord[]> {
  const checks: ParityCheckRecord[] = [];

  // 6. spirit --budget 100 --json
  const spirit = await runBoth(
    paths,
    getOracle,
    candidate,
    "oracle.spirit",
    "spirit --budget 100 --json",
    ["spirit", "--budget", "100", "--json"],
  );
  const spiritCmp = compareParityJson(
    normalizeSpiritPack(spirit.oracleRes.json),
    normalizeSpiritPack(spirit.candRes.json),
    { defaultNumericAbsTol: 1e-4 },
  );
  checks.push({
    name: "oracle.spirit",
    passed: spirit.oracleRes.exitCode === 0 && spirit.candRes.exitCode === 0 && spiritCmp.passed,
    skipped: false,
    detail: spiritCmp.passed
      ? "exact Golden Oracle snapshot vs TS Candidate parity on spirit --budget 100 --json"
      : spiritCmp.diffs
          .slice(0, 4)
          .map((d) => `${d.path}: ${d.detail}`)
          .join(" | "),
    diffs: spiritCmp.diffs,
  });

  // 7. fix-gaps offline contract parity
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

  // 8. ground spirit --json
  if (!hasRegisteredCommand(registered, "ground")) {
    checks.push({
      name: "oracle.ground",
      passed: false,
      skipped: false,
      detail: "Failed oracle.ground: 'ground' subcommand not mounted on Candidate",
      diffs: [],
    });
  } else {
    const gr = await runBoth(paths, getOracle, candidate, "oracle.ground", "ground spirit --json", [
      "ground",
      "spirit",
      "--json",
    ]);
    const grOracleNorm = normalizeGroundOutput(gr.oracleRes.json);
    const grCandNorm = normalizeGroundOutput(gr.candRes.json);
    const grCmp = compareParityJson(
      alignGroundPatchVerifiedForParity(grOracleNorm, grCandNorm),
      grCandNorm,
    );
    checks.push({
      name: "oracle.ground",
      passed: gr.oracleRes.exitCode === 0 && gr.candRes.exitCode === 0 && grCmp.passed,
      skipped: false,
      detail: grCmp.passed
        ? "exact Golden Oracle snapshot vs TS Candidate parity on ground spirit --json"
        : grCmp.diffs
            .slice(0, 4)
            .map((d) => `${d.path}: ${d.detail}`)
            .join(" | "),
      diffs: grCmp.diffs,
    });
  }

  // 9. trade link --json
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
  const tmpDir = createTempWorkDir("pob2-oracle-parity-");
  try {
    const checks: ParityCheckRecord[] = [];
    checks.push(...(await runMetaAndCraftDiffs(paths, getOracle, candidate, tmpDir)));
    checks.push(...(await runRebalanceDiffs(paths, getOracle, candidate)));
    checks.push(...(await runMountedOptionalCommandDiffs(paths, getOracle, candidate, registered)));
    checks.push(...(await runTighteningAndEmpiricalDiffs(paths, getOracle, candidate, tmpDir)));
    if (recordMode) {
      writeOracleSnapshots(paths.oracleSnapshotsPath, {
        schemaVersion: 1,
        source: "frozen-python-oracle-phase1",
        recordedAt: new Date().toISOString().slice(0, 10),
        entries: recordedEntries,
      });
    }
    return { oracleReady: true, candidateReady: true, checks };
  } finally {
    removeDirSafe(tmpDir);
  }
}
