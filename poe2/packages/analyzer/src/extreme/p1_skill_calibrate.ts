// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, readStringOr } from "@pob4agents/core";
import type { SkillGroupsResult } from "../inspect_tree_skills.js";
import {
  type AnalyzerWorker,
  readFiniteNumber,
  readRecord,
  readRecordArray,
  roundTo,
} from "../worker_adapter.js";

export interface MainSkillCalibrationResult {
  readonly originalGroup: number;
  readonly selectedGroup: number;
  readonly calibrated: boolean;
  readonly originalSkillName: string;
  readonly selectedSkillName: string;
  readonly originalDps: number;
  readonly selectedDps: number;
  readonly groupSpeedByName: ReadonlyMap<string, number>;
  readonly warning: string | null;
}

function readGroupPrimaryGemName(grp: Readonly<Record<string, unknown>>): string {
  const gems =
    readRecordArray(grp, "gems").length > 0
      ? readRecordArray(grp, "gems")
      : readRecordArray(grp, "gemList");
  const activeGem = gems.find((g) => g.enabled !== false && g.support !== true) ?? gems[0];
  if (activeGem !== undefined) {
    const nm = (readStringOr(activeGem, "name") || readStringOr(activeGem, "nameSpec")).trim();
    if (nm.length > 0) return nm;
  }
  return readStringOr(grp, "label").trim();
}

function isLowUtilityOrDefaultGroup(grp: Readonly<Record<string, unknown>>, name: string): boolean {
  const srcLow = readStringOr(grp, "source").trim().toLowerCase();
  if (srcLow.includes("default attack")) {
    return true;
  }
  const low = name.toLowerCase();
  return (
    low === "shroud" ||
    low === "raise shield" ||
    low === "blink" ||
    low === "dodge roll" ||
    low.includes("presence") ||
    low.includes("wind dancer") ||
    low.includes("herald of")
  );
}

async function setMainSocketGroupStrict(
  worker: AnalyzerWorker,
  groupIndex: number,
  context: string,
): Promise<void> {
  try {
    const res = await worker.call(
      "set_build_field",
      { field: "mainSocketGroup", value: groupIndex },
      15_000,
    );
    if (res.ok === false) {
      throw new Error("bridge returned ok=false");
    }
  } catch (cause: unknown) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    throw new AppError(
      "POE2-BRIDGE-ERROR",
      "BridgeError",
      `Failed to set mainSocketGroup=${groupIndex} (${context}): ${msg}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
}

/**
 * Probe enabled skill groups inside the isolated shadow CoW sandbox so a low-DPS utility group
 * (like R1's `Shroud` at 74 DPS) automatically calibrates to the build's real main output skill
 * (like `Thunderous Impact` at 265k DPS), while recording each skill group's measured Speed (APS).
 * Guarantees restoration of `mainSocketGroup` in `finally` and throws `BridgeError` if restoring fails.
 */
export async function calibrateMainSocketGroupInShadow(params: {
  readonly worker: AnalyzerWorker;
  readonly skills: SkillGroupsResult;
  readonly currentStatsMap: Readonly<Record<string, unknown>>;
  readonly explicitMainGroup?: number | undefined;
}): Promise<MainSkillCalibrationResult> {
  const { worker, skills, currentStatsMap, explicitMainGroup } = params;
  const originalGroup = Math.max(1, skills.mainSocketGroup);
  const origGrpRec = skills.groups[originalGroup - 1];
  const originalSkillName =
    origGrpRec !== undefined ? readGroupPrimaryGemName(origGrpRec) : "Primary Skill";
  const originalDps =
    readFiniteNumber(currentStatsMap, "CombinedDPS", 0) ||
    readFiniteNumber(currentStatsMap, "TotalDPS", 0);
  const groupSpeedByName = new Map<string, number>();

  if (
    explicitMainGroup !== undefined &&
    explicitMainGroup >= 1 &&
    explicitMainGroup <= skills.groups.length
  ) {
    if (explicitMainGroup !== originalGroup) {
      await setMainSocketGroupStrict(worker, explicitMainGroup, "explicit main group");
    }
    const selRec = skills.groups[explicitMainGroup - 1];
    return {
      originalGroup,
      selectedGroup: explicitMainGroup,
      calibrated: explicitMainGroup !== originalGroup,
      originalSkillName,
      selectedSkillName: selRec !== undefined ? readGroupPrimaryGemName(selRec) : originalSkillName,
      originalDps,
      selectedDps: originalDps,
      groupSpeedByName,
      warning: null,
    };
  }

  if (skills.groups.length <= 1) {
    return {
      originalGroup,
      selectedGroup: originalGroup,
      calibrated: false,
      originalSkillName,
      selectedSkillName: originalSkillName,
      originalDps,
      selectedDps: originalDps,
      groupSpeedByName,
      warning: null,
    };
  }

  let bestGroup = originalGroup;
  let bestDps = originalDps;
  let bestName = originalSkillName;
  let probeSupported = true;
  let currentGroup: number | null = originalGroup;
  let desiredFinalGroup = originalGroup;
  let shouldCalibrate = false;

  try {
    for (let i = 0; i < skills.groups.length; i += 1) {
      const grp = skills.groups[i];
      if (grp === undefined || grp.enabled === false) continue;
      const gi = i + 1;
      const grpName = readGroupPrimaryGemName(grp);
      if (grpName.length === 0) continue;
      const isDefault = readStringOr(grp, "source").trim().toLowerCase().includes("default attack");
      try {
        // Mark worker state unconfirmed BEFORE sending the mutating RPC so a timeout/reject after
        // the worker applied the switch never lets `finally` skip restoration.
        currentGroup = null;
        const setRes = await worker.call(
          "set_build_field",
          { field: "mainSocketGroup", value: gi },
          15_000,
        );
        if (setRes.ok === false) {
          probeSupported = false;
          break;
        }
        currentGroup = gi;
      } catch {
        probeSupported = false;
        break;
      }
      try {
        const stPayload = await worker.call("get_stats", {}, 15_000);
        const rawSt = readRecord(stPayload, "stats");
        const stMap = Object.keys(rawSt).length > 0 ? rawSt : stPayload;
        const dps =
          readFiniteNumber(stMap, "CombinedDPS", 0) || readFiniteNumber(stMap, "TotalDPS", 0);
        const spd = readFiniteNumber(stMap, "Speed", 0);
        if (spd > 0) groupSpeedByName.set(grpName.toLowerCase(), spd);
        if (!isDefault && dps > bestDps) {
          bestGroup = gi;
          bestDps = dps;
          bestName = grpName;
        }
      } catch {
        probeSupported = false;
        break;
      }
    }
    const origIsUtility =
      origGrpRec !== undefined && isLowUtilityOrDefaultGroup(origGrpRec, originalSkillName);
    shouldCalibrate =
      probeSupported &&
      bestGroup !== originalGroup &&
      bestDps > 0 &&
      (originalDps <= 0 ||
        (origIsUtility && bestDps >= Math.max(originalDps * 2, originalDps + 500)) ||
        bestDps >= Math.max(originalDps * 10, originalDps + 5000));
    desiredFinalGroup = shouldCalibrate ? bestGroup : originalGroup;
  } finally {
    if (currentGroup !== desiredFinalGroup) {
      await setMainSocketGroupStrict(worker, desiredFinalGroup, "restoring shadow mainSocketGroup");
    }
  }

  return {
    originalGroup,
    selectedGroup: desiredFinalGroup,
    calibrated: shouldCalibrate,
    originalSkillName,
    selectedSkillName: shouldCalibrate ? bestName : originalSkillName,
    originalDps,
    selectedDps: shouldCalibrate ? bestDps : originalDps,
    groupSpeedByName,
    warning: shouldCalibrate
      ? `Auto-calibrated target main skill from SkillGroup#${originalGroup} (${originalSkillName}, ${roundTo(originalDps, 2)} DPS) to SkillGroup#${desiredFinalGroup} (${bestName}, ${roundTo(bestDps, 2)} DPS).`
      : null,
  };
}
