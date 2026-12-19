// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { validateEnvelope } from "../comparator.js";
import {
  buildTargetEnv,
  createTempWorkDir,
  hasRegisteredCommand,
  probeCandidateCommands,
  removeDirSafe,
  resolveCandidateTarget,
  runCommandAsync,
} from "../oracle/targets.js";
import {
  isRecord,
  type ParityCheckRecord,
  type ParityPaths,
  type ParityTarget,
  type RegisteredCommandsMap,
} from "../types.js";
import { runGate3RegexChecks } from "./regex.js";
import { runStage3SetupCheck } from "./stage3.js";
import {
  runGate2Cn401ZeroLeak,
  runGate2TabletManifest,
  runGate2TabletPlanChecks,
} from "./tablet.js";
import {
  runEmpirical34Checks,
  runWorkloadS1Craft,
  runWorkloadS2Relic,
  runWorkloadS4ChaosAndTokenGuard,
} from "./workloads.js";

async function runGate1OfflineChecks(
  paths: ParityPaths,
  candidate: ParityTarget,
  registered: RegisteredCommandsMap,
  stage3CliDetected: boolean,
): Promise<ParityCheckRecord[]> {
  const checks: ParityCheckRecord[] = [];

  // 1a. --version --json & about --json
  const verRes = await runCommandAsync(candidate.buildCommand(["--version", "--json"]), {
    cwd: paths.repoRoot,
    env: candidate.env,
    timeoutMs: 15_000,
  });
  const aboutRes = await runCommandAsync(candidate.buildCommand(["about", "--json"]), {
    cwd: paths.repoRoot,
    env: candidate.env,
    timeoutMs: 15_000,
  });
  const vaErrors: string[] = [];
  if (verRes.exitCode !== 0) {
    vaErrors.push(`--version exit=${verRes.exitCode}`);
  } else {
    vaErrors.push(...validateEnvelope(verRes.json, true));
    if (
      !isRecord(verRes.json) ||
      verRes.json.name !== "pob2" ||
      typeof verRes.json.version !== "string"
    ) {
      vaErrors.push("--version missing name='pob2' or version");
    }
  }
  if (aboutRes.exitCode !== 0) {
    vaErrors.push(`about exit=${aboutRes.exitCode}`);
  } else {
    vaErrors.push(...validateEnvelope(aboutRes.json, true));
    if (
      !isRecord(aboutRes.json) ||
      aboutRes.json.license !== "GPL-3.0-only" ||
      aboutRes.json.tokenHeader !== "X-PoB2-Token"
    ) {
      vaErrors.push("about missing GPL-3.0-only or X-PoB2-Token");
    }
  }
  checks.push({
    name: "gate1.version_and_about",
    passed: vaErrors.length === 0,
    skipped: false,
    detail:
      vaErrors.length === 0
        ? "verified --version --json and about --json envelopes, license, and X-PoB2-Token"
        : vaErrors.join(" | "),
    diffs: [],
  });

  // 1b. status --no-start --json (isolated runtime dir -> stopped daemon exits 5)
  const tmpStatusRt = createTempWorkDir("pob2-parity-status-");
  try {
    const statusEnv = buildTargetEnv(paths, tmpStatusRt);
    const statusRes = await runCommandAsync(
      candidate.buildCommand(["status", "--no-start", "--json"]),
      { cwd: paths.repoRoot, env: statusEnv, timeoutMs: 15_000 },
    );
    const sErrors: string[] = [];
    const aliveFlag =
      isRecord(statusRes.json) && typeof statusRes.json.alive === "boolean"
        ? statusRes.json.alive
        : null;
    if (aliveFlag === null) {
      sErrors.push(`status missing boolean alive (exit=${statusRes.exitCode})`);
    } else if (aliveFlag === false) {
      const exitOk = stage3CliDetected
        ? statusRes.exitCode === 5
        : statusRes.exitCode === 5 || statusRes.exitCode === 0;
      if (!exitOk) {
        sErrors.push(`stopped status --no-start expected exit 5, got exit=${statusRes.exitCode}`);
      }
      if (!isRecord(statusRes.json) || statusRes.json.game !== "poe2") {
        sErrors.push("status missing envelope game='poe2'");
      }
    } else if (statusRes.exitCode !== 0) {
      sErrors.push(`running status exit=${statusRes.exitCode}`);
    } else {
      sErrors.push(...validateEnvelope(statusRes.json, true));
    }
    checks.push({
      name: "gate1.status_no_start",
      passed: sErrors.length === 0,
      skipped: false,
      detail:
        sErrors.length === 0
          ? `verified status --no-start --json (alive=${String(aliveFlag)}, exit=${statusRes.exitCode})`
          : sErrors.join(" | "),
      diffs: [],
    });
  } finally {
    removeDirSafe(tmpStatusRt);
  }

  // 1c. --fields case-insensitive valid projection + array traversal + unknown field POE2-INVALID-FIELD
  const fErrors: string[] = [];
  const projRes = await runCommandAsync(
    candidate.buildCommand(["about", "--fields", "VERSION,License", "--json"]),
    { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 15_000 },
  );
  if (projRes.exitCode !== 0 || !isRecord(projRes.json)) {
    fErrors.push(`valid --fields exit=${projRes.exitCode}`);
  } else {
    fErrors.push(...validateEnvelope(projRes.json, true));
    if (
      typeof projRes.json.version !== "string" ||
      projRes.json.license !== "GPL-3.0-only" ||
      Object.hasOwn(projRes.json, "tokenHeader")
    ) {
      fErrors.push(`unexpected projection keys: ${Object.keys(projRes.json).join(",")}`);
    }
  }
  const arrProjRes = await runCommandAsync(
    candidate.buildCommand(["help", "--fields", "Name,Commands.Name", "--json"]),
    { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 15_000 },
  );
  const projectedCommands = isRecord(arrProjRes.json) ? arrProjRes.json.commands : null;
  const arrProjOk =
    arrProjRes.exitCode === 0 &&
    ((Array.isArray(projectedCommands) && projectedCommands.length > 0) ||
      (isRecord(projectedCommands) &&
        Array.isArray(projectedCommands.name) &&
        projectedCommands.name.length > 0));
  if (!arrProjOk) {
    fErrors.push(`list --fields exit=${arrProjRes.exitCode}`);
  }
  const badFieldRes = await runCommandAsync(
    candidate.buildCommand(["about", "--fields", "nonexistent_field_xyz", "--json"]),
    { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 15_000 },
  );
  if (
    badFieldRes.exitCode !== 1 ||
    !isRecord(badFieldRes.json) ||
    badFieldRes.json.ok !== false ||
    badFieldRes.json.code !== "POE2-INVALID-FIELD"
  ) {
    fErrors.push(
      `unknown --fields expected exit 1 POE2-INVALID-FIELD, got exit=${badFieldRes.exitCode} code=${isRecord(badFieldRes.json) ? String(badFieldRes.json.code) : "null"}`,
    );
  }
  checks.push({
    name: "gate1.fields_projection",
    passed: fErrors.length === 0,
    skipped: false,
    detail:
      fErrors.length === 0
        ? "verified case-insensitive --fields projection, list traversal, and unknown field exit 1 POE2-INVALID-FIELD"
        : fErrors.join(" | "),
    diffs: [],
  });

  checks.push(await runGate1CrossGameCheck(paths, candidate, registered));

  return checks;
}

async function runGate1CrossGameCheck(
  paths: ParityPaths,
  candidate: ParityTarget,
  registered: RegisteredCommandsMap,
): Promise<ParityCheckRecord> {
  // 1d. PoE1 <PathOfBuilding> XML cross-game block (exit 1, POE2-CROSS-GAME-BLOCK, #TG-TS6)
  const tmpXmlDir = createTempWorkDir("pob2-parity-poe1xml-");
  try {
    const poe1File = path.join(tmpXmlDir, "poe1_build.xml");
    fs.writeFileSync(
      poe1File,
      '<?xml version="1.0" encoding="UTF-8"?>\n<PathOfBuilding><Build level="95" className="Witch"/></PathOfBuilding>\n',
      "utf8",
    );
    const useLoad = hasRegisteredCommand(registered, "load");
    const cmdArgs = useLoad
      ? ["load", poe1File, "--json"]
      : ["craft", "inspect", "--file", poe1File, "--json"];
    const res = await runCommandAsync(candidate.buildCommand(cmdArgs), {
      cwd: paths.repoRoot,
      env: candidate.env,
      timeoutMs: 15_000,
    });
    const details = isRecord(res.json) && isRecord(res.json.details) ? res.json.details : null;
    const otherProduct =
      details !== null && isRecord(details.otherProduct) ? details.otherProduct : null;
    const tgTs6Ok =
      isRecord(res.json) &&
      res.json.equivalentCommand === undefined &&
      otherProduct?.name === "pob4agents" &&
      !res.stdout.includes("POB_");
    const ok =
      res.exitCode === 1 &&
      isRecord(res.json) &&
      res.json.ok === false &&
      res.json.code === "POE2-CROSS-GAME-BLOCK" &&
      tgTs6Ok;
    return {
      name: "gate1.cross_game_xml_block",
      passed: ok,
      skipped: false,
      detail: ok
        ? `verified PoE1 <PathOfBuilding> XML blocked via '${useLoad ? "load" : "craft inspect"}' (exit 1, POE2-CROSS-GAME-BLOCK, #TG-TS6 clean redirect)`
        : `exitCode=${res.exitCode}, code=${isRecord(res.json) ? String(res.json.code) : "null"}, tgTs6Ok=${tgTs6Ok}`,
      diffs: [],
    };
  } finally {
    removeDirSafe(tmpXmlDir);
  }
}

export async function runGatesVerification(
  paths: ParityPaths,
): Promise<{ readonly candidateReady: boolean; readonly checks: ParityCheckRecord[] }> {
  const candidate = resolveCandidateTarget(paths);
  if (!candidate.ready) {
    return {
      candidateReady: false,
      checks: [
        {
          name: "gates.candidate_ready",
          passed: true,
          skipped: true,
          detail: "Skipped live Gates 1-3 & Workloads verification (apps/cli not built).",
          diffs: [],
        },
      ],
    };
  }

  const registered = probeCandidateCommands(candidate, paths.repoRoot);
  const setupProbe = await runStage3SetupCheck(paths, candidate);
  const checks: ParityCheckRecord[] = [];
  checks.push(
    ...(await runGate1OfflineChecks(paths, candidate, registered, setupProbe.stage3CliDetected)),
  );
  checks.push(await runGate2TabletManifest(paths, candidate));
  checks.push(...(await runGate2TabletPlanChecks(paths, candidate)));
  checks.push(await runGate2Cn401ZeroLeak(paths, candidate, registered));
  checks.push(...(await runGate3RegexChecks(paths, candidate)));
  checks.push(await runWorkloadS1Craft(paths, candidate));
  checks.push(await runWorkloadS2Relic(paths, candidate));
  checks.push(
    ...(await runWorkloadS4ChaosAndTokenGuard(paths, candidate, registered, setupProbe.check)),
  );
  checks.push(...(await runEmpirical34Checks(paths, candidate)));

  return { candidateReady: true, checks };
}
