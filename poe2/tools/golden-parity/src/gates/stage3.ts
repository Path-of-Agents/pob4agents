// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { validateWaystoneRegexOutput } from "../comparator.js";
import {
  buildTargetEnv,
  createTempWorkDir,
  removeDirSafe,
  runCommandAsync,
} from "../oracle/targets.js";
import { isRecord, type ParityCheckRecord, type ParityPaths, type ParityTarget } from "../types.js";

export interface Stage3SetupCheckResult {
  readonly check: ParityCheckRecord;
  readonly stage3CliDetected: boolean;
}

/**
 * Verify Stage 3 `pob2 setup` contract (#TG-TS5):
 * - `pob2 setup --workspace <tmp> --all --json` deploys all 4 paths (workspace + global).
 * - Default `pob2 setup --workspace <tmp> --json` deploys ONLY the 2 workspace paths and leaves
 *   `HOME` / `USERPROFILE` completely untouched.
 * Falls back cleanly on pre-Stage-3 candidate builds (`a345ef0` before CLI slice merges) while
 * reporting `stage3CliDetected: false`.
 */
export async function runStage3SetupCheck(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<Stage3SetupCheckResult> {
  const setupRoot = createTempWorkDir("pob2-parity-setup-");
  const wsAll = path.join(setupRoot, "ws-all");
  const homeAll = path.join(setupRoot, "home-all");
  const wsDef = path.join(setupRoot, "ws-default");
  const homeDef = path.join(setupRoot, "home-default");
  fs.mkdirSync(wsAll, { recursive: true });
  fs.mkdirSync(homeAll, { recursive: true });
  fs.mkdirSync(wsDef, { recursive: true });
  fs.mkdirSync(homeDef, { recursive: true });

  const failures: string[] = [];
  let stage3CliDetected = true;

  try {
    const allEnv = buildTargetEnv(paths, path.join(setupRoot, "rt-all"), {
      HOME: homeAll,
      USERPROFILE: homeAll,
    });
    const allRes = await runCommandAsync(
      candidate.buildCommand(["setup", "--workspace", wsAll, "--all", "--json"]),
      { cwd: paths.repoRoot, env: allEnv, timeoutMs: 20_000 },
    );

    const errMsg =
      isRecord(allRes.json) && typeof allRes.json.error === "string"
        ? allRes.json.error
        : `${allRes.stdout}\n${allRes.stderr}`;
    const isPreStage3UnknownAll =
      allRes.exitCode === 1 && /unknown\s+(?:option|flag).+--all/i.test(errMsg);

    if (isPreStage3UnknownAll) {
      stage3CliDetected = false;
      const legacyRes = await runCommandAsync(
        candidate.buildCommand(["setup", "--workspace", wsAll, "--json"]),
        { cwd: paths.repoRoot, env: allEnv, timeoutMs: 20_000 },
      );
      if (legacyRes.exitCode !== 0 || !isRecord(legacyRes.json) || legacyRes.json.ok !== true) {
        failures.push(`legacy setup failed: exit=${legacyRes.exitCode}`);
      } else {
        const expectedPaths = [
          path.join(wsAll, ".dsh", "skills", "pob2", "SKILL.md"),
          path.join(wsAll, ".agents", "skills", "pob2", "SKILL.md"),
          path.join(homeAll, ".dsh", "skills", "pob2", "SKILL.md"),
          path.join(homeAll, ".agents", "skills", "pob2", "SKILL.md"),
        ];
        for (const expectedSkill of expectedPaths) {
          if (!fs.existsSync(expectedSkill)) {
            failures.push(
              `missing deployed skill file: ${path.relative(setupRoot, expectedSkill)}`,
            );
          }
        }
        const targets = Array.isArray(legacyRes.json.targets) ? legacyRes.json.targets : [];
        if (targets.length !== 4) {
          failures.push(`expected 4 legacy setup targets, got ${targets.length}`);
        }
      }
    } else {
      // Stage 3 strict mode: verify `--all` (6 dirs) AND default workspace-only (3 dirs, HOME untouched).
      if (allRes.exitCode !== 0 || !isRecord(allRes.json) || allRes.json.ok !== true) {
        failures.push(`setup --all failed: exit=${allRes.exitCode}`);
      } else {
        const expectedAllPaths = [
          path.join(wsAll, ".claude", "skills", "pob2", "SKILL.md"),
          path.join(wsAll, ".dsh", "skills", "pob2", "SKILL.md"),
          path.join(wsAll, ".agents", "skills", "pob2", "SKILL.md"),
          path.join(homeAll, ".claude", "skills", "pob2", "SKILL.md"),
          path.join(homeAll, ".dsh", "skills", "pob2", "SKILL.md"),
          path.join(homeAll, ".agents", "skills", "pob2", "SKILL.md"),
        ];
        for (const expectedSkill of expectedAllPaths) {
          if (!fs.existsSync(expectedSkill)) {
            failures.push(
              `setup --all missing deployed skill file: ${path.relative(setupRoot, expectedSkill)}`,
            );
          }
        }
        const targets = Array.isArray(allRes.json.targets) ? allRes.json.targets : [];
        if (targets.length !== 6) {
          failures.push(`setup --all expected 6 targets, got ${targets.length}`);
        }
      }

      const defEnv = buildTargetEnv(paths, path.join(setupRoot, "rt-def"), {
        HOME: homeDef,
        USERPROFILE: homeDef,
      });
      const defRes = await runCommandAsync(
        candidate.buildCommand(["setup", "--workspace", wsDef, "--json"]),
        { cwd: paths.repoRoot, env: defEnv, timeoutMs: 20_000 },
      );
      if (defRes.exitCode !== 0 || !isRecord(defRes.json) || defRes.json.ok !== true) {
        failures.push(`default setup failed: exit=${defRes.exitCode}`);
      } else {
        const expectedWsPaths = [
          path.join(wsDef, ".claude", "skills", "pob2", "SKILL.md"),
          path.join(wsDef, ".dsh", "skills", "pob2", "SKILL.md"),
          path.join(wsDef, ".agents", "skills", "pob2", "SKILL.md"),
        ];
        for (const expectedSkill of expectedWsPaths) {
          if (!fs.existsSync(expectedSkill)) {
            failures.push(
              `default setup missing workspace skill: ${path.relative(setupRoot, expectedSkill)}`,
            );
          }
        }
        if (
          fs.existsSync(path.join(homeDef, ".claude")) ||
          fs.existsSync(path.join(homeDef, ".dsh")) ||
          fs.existsSync(path.join(homeDef, ".agents"))
        ) {
          failures.push("default setup touched HOME/USERPROFILE instead of staying workspace-only");
        }
        const targets = Array.isArray(defRes.json.targets) ? defRes.json.targets : [];
        if (targets.length !== 3) {
          failures.push(`default setup expected 3 workspace targets, got ${targets.length}`);
        }
      }
    }
  } finally {
    removeDirSafe(setupRoot);
  }

  return {
    stage3CliDetected,
    check: {
      name: "workloads.s4_tg_ts5_setup_4_skill_paths",
      passed: failures.length === 0,
      skipped: false,
      detail:
        failures.length === 0
          ? stage3CliDetected
            ? "verified pob2 setup --all (6 paths) AND default workspace-only (3 paths, HOME/USERPROFILE untouched)"
            : "verified pob2 setup deployed skill/SKILL.md to all 6 paths (pre-Stage-3 CLI)"
          : failures.join(" | "),
      diffs: [],
    },
  };
}

/**
 * Verify Chinese `--avoid` aliases (`最大抗性,无法回复,怪物晕眩积累`) on `regex waystone --realm cn`
 * using official PoE `"!..."` negation syntax, <=50 runes, and 0 decoy collisions.
 */
export async function runGate3WaystoneChineseCheck(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord> {
  const rawDoc: unknown = JSON.parse(fs.readFileSync(paths.waystoneBricksPath, "utf8"));
  const bricks = isRecord(rawDoc) && Array.isArray(rawDoc.bricks) ? rawDoc.bricks : [];
  const rawDecoys = isRecord(rawDoc) && Array.isArray(rawDoc.decoys) ? rawDoc.decoys : [];
  const expectedKeys = ["minus_max_res", "no_regen", "stun_buildup"];
  const expectedSet = new Set(expectedKeys);
  const targetMap = new Map<string, string>();
  const decoys: string[] = [];

  for (const b of bricks) {
    if (!isRecord(b) || typeof b.key !== "string" || typeof b.cn !== "string") continue;
    if (expectedSet.has(b.key)) targetMap.set(b.key, b.cn);
    else decoys.push(b.cn);
  }
  for (const d of rawDecoys) {
    if (isRecord(d) && typeof d.cn === "string") decoys.push(d.cn);
  }

  const failures: string[] = [];
  const res = await runCommandAsync(
    candidate.buildCommand([
      "regex",
      "waystone",
      "--avoid",
      "最大抗性,无法回复,怪物晕眩积累",
      "--realm",
      "cn",
      "--json",
    ]),
    { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
  );

  if (res.exitCode !== 0 || !isRecord(res.json)) {
    failures.push(`exit=${res.exitCode}`);
  } else {
    failures.push(...validateWaystoneRegexOutput(res.json, targetMap, decoys, null));
    const avoidOut = Array.isArray(res.json.avoid) ? res.json.avoid.map(String) : [];
    for (const k of expectedKeys) {
      if (!avoidOut.includes(k)) {
        failures.push(`avoid missing resolved key '${k}' (got ${JSON.stringify(avoidOut)})`);
      }
    }
    const covered = Array.isArray(res.json.coveredTargets)
      ? res.json.coveredTargets.map(String)
      : [];
    for (const k of expectedKeys) {
      if (!covered.includes(k)) {
        failures.push(`coveredTargets missing '${k}'`);
      }
    }
  }

  return {
    name: "gate3.waystone_regex_chinese_aliases",
    passed: failures.length === 0,
    skipped: false,
    detail:
      failures.length === 0
        ? 'verified Chinese regex waystone --avoid 最大抗性,无法回复,怪物晕眩积累 ("!..." syntax, <=50 runes, 0 decoy collisions)'
        : failures.join(" | "),
    diffs: [],
  };
}
