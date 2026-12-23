// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, readOptionalNumber, readStringOr } from "@pob4agents/core";
import type { ActiveSkillDetail } from "@pob4agents/schema";
import type { SkillGroupsResult } from "../inspect_tree_skills.js";
import {
  type AnalyzerWorker,
  readFiniteNumber,
  readRecord,
  readRecordArray,
  roundTo,
} from "../worker_adapter.js";
import { isBuiltinDefaultAttackGem, isSupportGemRecord } from "./p1_skill_probe.js";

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

interface PrimaryGemInfo {
  readonly gem: Readonly<Record<string, unknown>> | undefined;
  readonly name: string;
  readonly skillId: string;
  readonly gemId: string;
}

interface SkillGroupClassification {
  readonly isDefault: boolean;
  readonly isUtility: boolean;
}

function readGroupPrimaryGem(grp: Readonly<Record<string, unknown>>): PrimaryGemInfo {
  const gems =
    readRecordArray(grp, "gems").length > 0
      ? readRecordArray(grp, "gems")
      : readRecordArray(grp, "gemList");
  const activeGem =
    gems.find((g) => g.enabled !== false && !isSupportGemRecord(g)) ??
    gems.find((g) => g.enabled !== false && g.support !== true) ??
    gems[0];
  if (activeGem !== undefined) {
    const nm = (readStringOr(activeGem, "name") || readStringOr(activeGem, "nameSpec")).trim();
    const skillId = readStringOr(activeGem, "skillId").trim();
    const gemId = readStringOr(activeGem, "gemId").trim();
    return {
      gem: activeGem,
      name: nm.length > 0 ? nm : readStringOr(grp, "label").trim(),
      skillId,
      gemId,
    };
  }
  return {
    gem: undefined,
    name: readStringOr(grp, "label").trim(),
    skillId: "",
    gemId: "",
  };
}

function readStringListField(
  rec: Readonly<Record<string, unknown>>,
  key: string,
): readonly string[] {
  const raw = Object.hasOwn(rec, key) ? rec[key] : undefined;
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.length > 0) {
        out.push(trimmed);
      }
    }
  }
  return out;
}

function isFallbackUtilitySkillName(name: string): boolean {
  const low = name.trim().toLowerCase();
  if (low.length === 0) {
    return false;
  }
  return (
    low === "shroud" ||
    low === "raise shield" ||
    low === "blink" ||
    low === "dodge roll" ||
    low === "arctic armour" ||
    low === "thorns" ||
    low.includes("presence") ||
    low.includes("wind dancer") ||
    low.includes("herald of")
  );
}

/**
 * Data-driven classifier for PoB2 persistent reservation / defensive guard / aura / herald /
 * banner / dodge-replacement utility skills based on `Data/Skills/*.lua` `skillTypes` and
 * `spiritReservation`. Deliberately excludes active summonable minions (`CreatesMinion`) and
 * active Meta-trigger setups (`Meta` + `TriggersOtherSkill` / `Invocation`) so genuine main
 * output skills are never misclassified as utility.
 */
export function isUtilitySkillMetadata(
  skillTypes: readonly string[],
  spiritReservation?: number | undefined,
): boolean {
  const types = new Set<string>();
  for (const raw of skillTypes) {
    const norm = raw.trim().toLowerCase();
    if (norm.length > 0) {
      types.add(norm);
    }
  }
  const hasSpiritReservation =
    spiritReservation !== undefined && Number.isFinite(spiritReservation) && spiritReservation > 0;
  if (types.size === 0 && !hasSpiritReservation) {
    return false;
  }

  const hasCreatesMinion = types.has("createsminion");
  const hasMinion = types.has("minion");
  const hasMetaTrigger =
    types.has("meta") && (types.has("triggersotherskill") || types.has("invocation"));
  const isPersistentOrReserved =
    types.has("hasreservation") ||
    types.has("persistent") ||
    types.has("ongoingskill") ||
    hasSpiritReservation;
  const hasDirectOffense =
    types.has("attack") ||
    types.has("spell") ||
    types.has("hit") ||
    types.has("damage") ||
    types.has("summonstotem") ||
    types.has("throwstrap");

  if (
    types.has("guard") ||
    types.has("aura") ||
    types.has("isblasphemy") ||
    types.has("herald") ||
    types.has("dodgereplacement")
  ) {
    return true;
  }
  if (types.has("banner") && (isPersistentOrReserved || types.has("buff"))) {
    return true;
  }
  if (isPersistentOrReserved && types.has("buff") && !hasCreatesMinion && !hasMetaTrigger) {
    return true;
  }
  if (
    isPersistentOrReserved &&
    !hasCreatesMinion &&
    !hasMinion &&
    !hasMetaTrigger &&
    !hasDirectOffense
  ) {
    return true;
  }
  return false;
}

function classifySkillGroup(
  grp: Readonly<Record<string, unknown>>,
  groupIndex: number,
  activeDetailsByGroup: ReadonlyMap<number, readonly ActiveSkillDetail[]>,
): SkillGroupClassification {
  const srcLow = readStringOr(grp, "source").trim().toLowerCase();
  const primary = readGroupPrimaryGem(grp);
  if (isBuiltinDefaultAttackGem(srcLow, primary.name, primary.skillId, primary.gemId)) {
    return { isDefault: true, isUtility: true };
  }
  if (
    srcLow === "thorns" ||
    primary.skillId.toLowerCase() === "thornsplayer" ||
    primary.name.toLowerCase() === "thorns"
  ) {
    return { isDefault: false, isUtility: true };
  }

  const details = activeDetailsByGroup.get(groupIndex);
  if (details !== undefined && details.length > 0) {
    const allUtility = details.every(
      (detail) =>
        isUtilitySkillMetadata(detail.skillTypes ?? [], detail.spiritReservation) ||
        isFallbackUtilitySkillName(detail.name),
    );
    return { isDefault: false, isUtility: allUtility };
  }

  if (primary.gem !== undefined) {
    const gemTypes = [
      ...readStringListField(primary.gem, "skillTypes"),
      ...readStringListField(primary.gem, "tags"),
    ];
    const gemReservation =
      readOptionalNumber(primary.gem, "spiritReservation") ??
      readOptionalNumber(primary.gem, "reservation");
    if (isUtilitySkillMetadata(gemTypes, gemReservation)) {
      return { isDefault: false, isUtility: true };
    }
  }

  return {
    isDefault: false,
    isUtility: isFallbackUtilitySkillName(primary.name),
  };
}

function indexActiveSkillDetailsByGroup(
  details: readonly ActiveSkillDetail[],
): ReadonlyMap<number, readonly ActiveSkillDetail[]> {
  const byGroup = new Map<number, ActiveSkillDetail[]>();
  for (const detail of details) {
    const existing = byGroup.get(detail.groupIndex);
    if (existing !== undefined) {
      existing.push(detail);
    } else {
      byGroup.set(detail.groupIndex, [detail]);
    }
  }
  return byGroup;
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
 * Probe enabled skill groups inside the isolated shadow CoW sandbox so a low-DPS utility,
 * persistent reservation, guard, aura, or retaliation group (such as `Arctic Armour` or `Shroud`)
 * automatically calibrates to the build's real main output skill while recording each skill
 * group's measured Speed (APS). Guarantees restoration of `mainSocketGroup` in `finally` and
 * throws `BridgeError` if restoring fails.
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
    origGrpRec !== undefined ? readGroupPrimaryGem(origGrpRec).name : "Primary Skill";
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
      selectedSkillName:
        selRec !== undefined ? readGroupPrimaryGem(selRec).name : originalSkillName,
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

  const activeDetailsByGroup = indexActiveSkillDetailsByGroup(skills.activeSkillDetails);
  const origClassification: SkillGroupClassification =
    origGrpRec !== undefined
      ? classifySkillGroup(origGrpRec, originalGroup, activeDetailsByGroup)
      : { isDefault: false, isUtility: false };

  let bestActiveGroup = originalGroup;
  let bestActiveDps = origClassification.isUtility ? 0 : originalDps;
  let bestActiveName = originalSkillName;

  let bestAnyGroup = originalGroup;
  let bestAnyDps = originalDps;
  let bestAnyName = originalSkillName;

  let probeSupported = true;
  let currentGroup: number | null = originalGroup;
  let desiredFinalGroup = originalGroup;
  let selectedBestDps = originalDps;
  let selectedBestName = originalSkillName;
  let shouldCalibrate = false;

  try {
    for (let i = 0; i < skills.groups.length; i += 1) {
      const grp = skills.groups[i];
      if (grp === undefined || grp.enabled === false) continue;
      const gi = i + 1;
      const primary = readGroupPrimaryGem(grp);
      const grpName = primary.name;
      if (grpName.length === 0) continue;
      const grpClass = classifySkillGroup(grp, gi, activeDetailsByGroup);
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
        if (!grpClass.isDefault) {
          if (dps > bestAnyDps) {
            bestAnyGroup = gi;
            bestAnyDps = dps;
            bestAnyName = grpName;
          }
          if (!grpClass.isUtility && dps > bestActiveDps) {
            bestActiveGroup = gi;
            bestActiveDps = dps;
            bestActiveName = grpName;
          }
        }
      } catch {
        probeSupported = false;
        break;
      }
    }

    if (probeSupported && bestActiveGroup !== originalGroup && bestActiveDps > 0) {
      shouldCalibrate =
        originalDps <= 0 ||
        (origClassification.isUtility && bestActiveDps > originalDps) ||
        bestActiveDps >= Math.max(originalDps * 10, originalDps + 5000);
      if (shouldCalibrate) {
        desiredFinalGroup = bestActiveGroup;
        selectedBestDps = bestActiveDps;
        selectedBestName = bestActiveName;
      }
    } else if (
      probeSupported &&
      originalDps <= 0 &&
      bestAnyGroup !== originalGroup &&
      bestAnyDps > 0
    ) {
      shouldCalibrate = true;
      desiredFinalGroup = bestAnyGroup;
      selectedBestDps = bestAnyDps;
      selectedBestName = bestAnyName;
    }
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
    selectedSkillName: shouldCalibrate ? selectedBestName : originalSkillName,
    originalDps,
    selectedDps: shouldCalibrate ? selectedBestDps : originalDps,
    groupSpeedByName,
    warning: shouldCalibrate
      ? `Auto-calibrated target main skill from SkillGroup#${originalGroup} (${originalSkillName}, ${roundTo(originalDps, 2)} DPS) to SkillGroup#${desiredFinalGroup} (${selectedBestName}, ${roundTo(selectedBestDps, 2)} DPS).`
      : null,
  };
}
