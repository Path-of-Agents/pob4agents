// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import type { FixupBridgeCaller } from "./post_load.js";

type ActiveWeaponSet = 1 | 2 | 3;

interface OffSetSpiritCandidate {
  readonly index: number;
  readonly label: string;
  readonly slot: string;
  readonly reason: string;
}

interface SpiritBreakdownLookup {
  readonly hasBreakdown: boolean;
  readonly reservingGroupIndices: ReadonlySet<number>;
  readonly reservingNamesLower: ReadonlySet<string>;
}

const RESERVATION_NUMERIC_KEYS = [
  "totalGroupReservedFlat",
  "reservedFlat",
  "spiritReservationFlat",
  "spiritReserved",
  "reservedSpirit",
  "reservedPercent",
  "spiritReservationPercent",
] as const;

const RESERVATION_BOOLEAN_KEYS = [
  "reservesSpirit",
  "hasReservation",
  "isAura",
  "isPersistent",
  "isSpiritSkill",
] as const;

function resolveActiveWeaponSet(wsState: Readonly<Record<string, unknown>>): ActiveWeaponSet {
  const rawActive = readOptionalNumber(wsState, "activeWeaponSet");
  if (rawActive !== undefined && Number.isInteger(rawActive)) {
    if (rawActive === 3) {
      return 3;
    }
    if (rawActive === 2) {
      return 2;
    }
    if (rawActive === 1) {
      return 1;
    }
  }
  return readOptionalBoolean(wsState, "useSecondWeaponSet") === true ? 2 : 1;
}

function slotToWeaponSet(slotName: string): ActiveWeaponSet | null {
  const trimmed = slotName.trim();
  if (trimmed === "Weapon 1" || trimmed === "Weapon 2") {
    return 1;
  }
  if (trimmed === "Weapon 1 Swap" || trimmed === "Weapon 2 Swap") {
    return 2;
  }
  if (
    trimmed === "Weapon 1 Set 3" ||
    trimmed === "Weapon 2 Set 3" ||
    trimmed === "Weapon 1 Swap 2" ||
    trimmed === "Weapon 2 Swap 2"
  ) {
    return 3;
  }
  return null;
}

function isOffWeaponSetBinding(
  activeWs: ActiveWeaponSet,
  set1: boolean | undefined,
  set2: boolean | undefined,
  set3: boolean | undefined,
): boolean {
  const activeEnabled = activeWs === 1 ? set1 : activeWs === 2 ? set2 : set3;
  if (activeEnabled !== false) {
    return false;
  }
  return (
    (activeWs !== 1 && set1 === true) ||
    (activeWs !== 2 && set2 === true) ||
    (activeWs !== 3 && set3 === true)
  );
}

async function fetchSpiritReservationBreakdown(
  worker: FixupBridgeCaller,
): Promise<SpiritBreakdownLookup> {
  const reservingGroupIndices = new Set<number>();
  const reservingNamesLower = new Set<string>();
  try {
    const resp = await worker.call("get_spirit_breakdown", {});
    if (!isRecord(resp) || !Array.isArray(resp.entries)) {
      return { hasBreakdown: false, reservingGroupIndices, reservingNamesLower };
    }
    for (const rawEntry of resp.entries) {
      if (!isRecord(rawEntry)) {
        continue;
      }
      const totalFlat =
        readOptionalNumber(rawEntry, "totalGroupReservedFlat") ??
        readOptionalNumber(rawEntry, "reservedFlat") ??
        0;
      const pct = readOptionalNumber(rawEntry, "reservedPercent") ?? 0;
      if (totalFlat <= 0 && pct <= 0) {
        continue;
      }
      const groupIndex = readOptionalNumber(rawEntry, "groupIndex");
      if (groupIndex !== undefined && Number.isInteger(groupIndex) && groupIndex >= 1) {
        reservingGroupIndices.add(groupIndex);
      } else {
        const name = readOptionalString(rawEntry, "name")?.trim().toLowerCase();
        const label = readOptionalString(rawEntry, "label")?.trim().toLowerCase();
        if (name !== undefined && name.length > 0) {
          reservingNamesLower.add(name);
        }
        if (label !== undefined && label.length > 0) {
          reservingNamesLower.add(label);
        }
      }
    }
    if (reservingGroupIndices.size === 0 && Array.isArray(resp.breakdownReservations)) {
      for (const rawRow of resp.breakdownReservations) {
        if (!isRecord(rawRow)) {
          continue;
        }
        const total = readOptionalNumber(rawRow, "total") ?? 0;
        const skillName = readOptionalString(rawRow, "skillName")?.trim().toLowerCase();
        if (total > 0 && skillName !== undefined && skillName.length > 0) {
          reservingNamesLower.add(skillName);
        }
      }
    }
    return { hasBreakdown: true, reservingGroupIndices, reservingNamesLower };
  } catch {
    return { hasBreakdown: false, reservingGroupIndices, reservingNamesLower };
  }
}

function readExplicitReservationFlag(record: Readonly<Record<string, unknown>>): boolean | null {
  let sawExplicitZeroOrFalse = false;
  for (const key of RESERVATION_NUMERIC_KEYS) {
    const num = readOptionalNumber(record, key);
    if (num !== undefined) {
      if (num > 0) {
        return true;
      }
      sawExplicitZeroOrFalse = true;
    }
  }
  for (const key of RESERVATION_BOOLEAN_KEYS) {
    const flag = readOptionalBoolean(record, key);
    if (flag === true) {
      return true;
    }
    if (flag === false) {
      sawExplicitZeroOrFalse = true;
    }
  }
  return sawExplicitZeroOrFalse ? false : null;
}

function inspectGroupExplicitReservation(
  gWs: Readonly<Record<string, unknown>>,
  grpInfo: Readonly<Record<string, unknown>>,
): boolean | null {
  const wsFlag = readExplicitReservationFlag(gWs);
  if (wsFlag === true) {
    return true;
  }
  const grpFlag = readExplicitReservationFlag(grpInfo);
  if (grpFlag === true) {
    return true;
  }
  let sawExplicitFalse = wsFlag === false || grpFlag === false;
  const rawGems = Array.isArray(grpInfo.gems)
    ? grpInfo.gems
    : Array.isArray(grpInfo.gemList)
      ? grpInfo.gemList
      : [];
  for (const rawGem of rawGems) {
    if (!isRecord(rawGem) || readOptionalBoolean(rawGem, "enabled") === false) {
      continue;
    }
    const gemFlag = readExplicitReservationFlag(rawGem);
    if (gemFlag === true) {
      return true;
    }
    if (gemFlag === false) {
      sawExplicitFalse = true;
    }
  }
  return sawExplicitFalse ? false : null;
}

function collectGroupLowerNames(
  gWs: Readonly<Record<string, unknown>>,
  grpInfo: Readonly<Record<string, unknown>>,
): readonly string[] {
  const names: string[] = [];
  for (const raw of [
    readOptionalString(gWs, "label"),
    readOptionalString(grpInfo, "label"),
    readOptionalString(grpInfo, "displayLabel"),
  ]) {
    const trimmed = raw?.trim().toLowerCase();
    if (trimmed !== undefined && trimmed.length > 0) {
      names.push(trimmed);
    }
  }
  const rawGems = Array.isArray(grpInfo.gems)
    ? grpInfo.gems
    : Array.isArray(grpInfo.gemList)
      ? grpInfo.gemList
      : [];
  for (const rawGem of rawGems) {
    if (!isRecord(rawGem) || readOptionalBoolean(rawGem, "enabled") === false) {
      continue;
    }
    for (const raw of [
      readOptionalString(rawGem, "name"),
      readOptionalString(rawGem, "nameSpec"),
    ]) {
      const trimmed = raw?.trim().toLowerCase();
      if (trimmed !== undefined && trimmed.length > 0) {
        names.push(trimmed);
      }
    }
  }
  return names;
}

function hasSpiritReservationCandidateSignal(
  idx: number,
  gWs: Readonly<Record<string, unknown>>,
  grpInfo: Readonly<Record<string, unknown>>,
  isOffGlobalEnable: boolean,
  breakdown: SpiritBreakdownLookup,
): boolean {
  if (breakdown.hasBreakdown) {
    if (breakdown.reservingGroupIndices.has(idx)) {
      return true;
    }
    if (breakdown.reservingNamesLower.size > 0) {
      const names = collectGroupLowerNames(gWs, grpInfo);
      if (names.some((name) => breakdown.reservingNamesLower.has(name))) {
        return true;
      }
    }
    return false;
  }
  const explicitMeta = inspectGroupExplicitReservation(gWs, grpInfo);
  if (explicitMeta !== null) {
    return explicitMeta;
  }
  return isOffGlobalEnable;
}

interface RollbackFailure {
  readonly group: OffSetSpiritCandidate;
  readonly error: string;
}

export interface Detect2401SpiritResult {
  readonly fixups: Record<string, unknown>[];
  readonly warnings: string[];
  readonly mutated: boolean;
  readonly rollbackFailed: boolean;
  readonly baselineStats?: Record<string, unknown> | undefined;
}

async function probeAndDisableOffSetSpiritGroups(
  worker: FixupBridgeCaller,
  candidates: readonly OffSetSpiritCandidate[],
  initialUnreserved: number,
): Promise<{
  readonly disabledGroups: OffSetSpiritCandidate[];
  readonly restoredGroups: OffSetSpiritCandidate[];
  readonly afterUnreserved: number;
  readonly rollbackFailure?: RollbackFailure | undefined;
}> {
  const disabledGroups: OffSetSpiritCandidate[] = [];
  const restoredGroups: OffSetSpiritCandidate[] = [];
  let currentUnres = initialUnreserved;
  let rollbackFailure: RollbackFailure | undefined;

  for (const cand of candidates) {
    try {
      await worker.call("set_group", { index: cand.index, enabled: false });
    } catch {
      continue;
    }
    let nextUnres: number | undefined;
    try {
      const afterResp = await worker.call("get_stats", {});
      const afterStats = isRecord(afterResp) && isRecord(afterResp.stats) ? afterResp.stats : {};
      nextUnres = readOptionalNumber(afterStats, "SpiritUnreserved");
    } catch {
      nextUnres = undefined;
    }
    if (nextUnres !== undefined && nextUnres > currentUnres) {
      currentUnres = nextUnres;
      disabledGroups.push(cand);
    } else {
      try {
        await worker.call("set_group", { index: cand.index, enabled: true });
        restoredGroups.push(cand);
      } catch (err) {
        rollbackFailure = {
          group: cand,
          error: err instanceof Error ? err.message : String(err),
        };
        break;
      }
    }
  }

  return {
    disabledGroups,
    restoredGroups,
    afterUnreserved: currentUnres,
    ...(rollbackFailure !== undefined ? { rollbackFailure } : {}),
  };
}

async function buildNegativeActiveSpiritResult(
  worker: FixupBridgeCaller,
  activeWs: ActiveWeaponSet,
  spiritTotal: number,
  spiritUnres: number,
  restoredGroups: readonly OffSetSpiritCandidate[],
): Promise<Detect2401SpiritResult> {
  let isWeGame = false;
  try {
    const notesResp = await worker.call("get_notes", {});
    const notesRaw = isRecord(notesResp) ? (readOptionalString(notesResp, "text") ?? "") : "";
    isWeGame = notesRaw.includes("WeGame PoE2 CN Import");
  } catch {
    // Best-effort check.
  }
  return {
    fixups: [
      {
        issue: "spirit_negative_active_set",
        kind: "negative_spirit_active_set",
        activeWeaponSet: activeWs,
        spiritTotal,
        spiritUnreserved: spiritUnres,
        isWeGameImport: isWeGame,
        autoFixed: false,
        ...(restoredGroups.length > 0 ? { restoredGroups } : {}),
      },
    ],
    warnings: [
      isWeGame
        ? `[spirit-negative] SpiritUnreserved=${Math.round(spiritUnres)} (Spirit=${Math.round(spiritTotal)}): WeGame API does not export persistent Spirit aura toggle states; verify enabled auras.`
        : `[spirit-negative] SpiritUnreserved=${Math.round(spiritUnres)} (Spirit=${Math.round(spiritTotal)}): Active weapon-set persistent Spirit is negative; verify enabled auras.`,
    ],
    mutated: false,
    rollbackFailed: false,
  };
}

/**
 * Detect and optionally disable inactive weapon-set aura/persistent Spirit groups causing
 * false negative `SpiritUnreserved` (#2401), symmetrically supporting Weapon Sets 1, 2, and 3.
 * Only groups with Spirit reservation signals are targeted, and each toggle is verified via
 * `get_stats` with immediate rollback if Spirit does not improve or re-checking fails.
 */
export async function detectAndFix2401Spirit(
  worker: FixupBridgeCaller,
  autoFix: boolean,
): Promise<Detect2401SpiritResult> {
  const fixups: Record<string, unknown>[] = [];
  const warnings: string[] = [];
  let stats: Record<string, unknown>;
  try {
    const statsResp = await worker.call("get_stats", {});
    stats = isRecord(statsResp) && isRecord(statsResp.stats) ? statsResp.stats : {};
  } catch {
    return { fixups, warnings, mutated: false, rollbackFailed: false };
  }

  const spiritTotal = readOptionalNumber(stats, "Spirit") ?? 0;
  const spiritUnres = readOptionalNumber(stats, "SpiritUnreserved") ?? spiritTotal;
  if (spiritUnres >= 0) {
    return { fixups, warnings, mutated: false, rollbackFailed: false, baselineStats: stats };
  }

  let wsState: Record<string, unknown>;
  let skills: Record<string, unknown>;
  try {
    const wsResp = await worker.call("get_weapon_set_state", {});
    wsState = isRecord(wsResp) ? wsResp : {};
    const skillsResp = await worker.call("list_skills", {});
    skills = isRecord(skillsResp) ? skillsResp : {};
  } catch {
    return { fixups, warnings, mutated: false, rollbackFailed: false, baselineStats: stats };
  }

  const breakdown = await fetchSpiritReservationBreakdown(worker);
  const activeWs = resolveActiveWeaponSet(wsState);
  const wsGroups = Array.isArray(wsState.skillWeaponSets) ? wsState.skillWeaponSets : [];
  const groups = Array.isArray(skills.groups) ? skills.groups : [];
  const offSet: OffSetSpiritCandidate[] = [];

  for (let i = 0; i < wsGroups.length; i += 1) {
    const gWs = wsGroups[i];
    if (!isRecord(gWs) || readOptionalBoolean(gWs, "enabled") !== true) {
      continue;
    }
    const idx = i + 1;
    const rawGrp = groups[i];
    const grpInfo = isRecord(rawGrp) ? rawGrp : {};
    const slotName = readOptionalString(grpInfo, "slot") ?? "";
    const set1 = readOptionalBoolean(gWs, "set1");
    const set2 = readOptionalBoolean(gWs, "set2");
    const set3 = readOptionalBoolean(gWs, "set3");
    const eg1 = readOptionalBoolean(gWs, "gem1EnableGlobal1");
    const eg2 = readOptionalBoolean(gWs, "gem1EnableGlobal2");
    const eg3 = readOptionalBoolean(gWs, "gem1EnableGlobal3");

    const slotWs = slotToWeaponSet(slotName);
    const isOffSlot = slotWs !== null && slotWs !== activeWs;
    const isOffGlobalEnable = isOffWeaponSetBinding(activeWs, eg1, eg2, eg3);
    const isOffBinding = isOffWeaponSetBinding(activeWs, set1, set2, set3) || isOffGlobalEnable;

    if (
      (isOffSlot || isOffBinding) &&
      hasSpiritReservationCandidateSignal(idx, gWs, grpInfo, isOffGlobalEnable, breakdown)
    ) {
      offSet.push({
        index: idx,
        label:
          readOptionalString(gWs, "label") ??
          readOptionalString(grpInfo, "label") ??
          `Group #${idx}`,
        slot: slotName,
        reason: isOffSlot ? "off_weapon_set_slot" : "off_weapon_set_binding",
      });
    }
  }

  if (offSet.length === 0) {
    return buildNegativeActiveSpiritResult(worker, activeWs, spiritTotal, spiritUnres, []);
  }

  if (!autoFix) {
    fixups.push({
      issue: "#2401",
      kind: "false_negative_spirit_offset_aura",
      activeWeaponSet: activeWs,
      spiritUnreservedBefore: spiritUnres,
      spiritUnreservedAfter: spiritUnres,
      detectedGroups: offSet,
      autoFixed: false,
      disabledGroups: [],
    });
    warnings.push(
      `[#2401] Detected ${offSet.length} inactive weapon-set aura/persistent group(s) causing negative SpiritUnreserved (${Math.round(spiritUnres)}).`,
    );
    return { fixups, warnings, mutated: false, rollbackFailed: false };
  }

  const probe = await probeAndDisableOffSetSpiritGroups(worker, offSet, spiritUnres);
  if (probe.rollbackFailure !== undefined) {
    const failed = probe.rollbackFailure;
    fixups.push({
      issue: "#2401",
      kind: "spirit_fixup_rollback_failed",
      activeWeaponSet: activeWs,
      spiritUnreservedBefore: spiritUnres,
      spiritUnreservedAfter: probe.afterUnreserved,
      detectedGroups: offSet,
      autoFixed: false,
      stateDirty: true,
      disabledGroups: probe.disabledGroups,
      ...(probe.restoredGroups.length > 0 ? { restoredGroups: probe.restoredGroups } : {}),
      failedRestoreGroup: failed.group,
      rollbackError: failed.error,
    });
    warnings.push(
      `[#2401] Rollback failed while re-enabling group #${failed.group.index} '${failed.group.label}' after spirit probe (${failed.error}); aborted remaining auto-fixups because live skill state is dirty.`,
    );
    return { fixups, warnings, mutated: true, rollbackFailed: true };
  }
  if (probe.disabledGroups.length === 0) {
    return buildNegativeActiveSpiritResult(
      worker,
      activeWs,
      spiritTotal,
      spiritUnres,
      probe.restoredGroups,
    );
  }

  fixups.push({
    issue: "#2401",
    kind: "false_negative_spirit_offset_aura",
    activeWeaponSet: activeWs,
    spiritUnreservedBefore: spiritUnres,
    spiritUnreservedAfter: probe.afterUnreserved,
    detectedGroups: offSet,
    autoFixed: true,
    disabledGroups: probe.disabledGroups,
    ...(probe.restoredGroups.length > 0 ? { restoredGroups: probe.restoredGroups } : {}),
  });
  warnings.push(
    `[#2401] Disabled ${probe.disabledGroups.length} inactive weapon-set aura/persistent group(s) (SpiritUnreserved ${Math.round(spiritUnres)} -> ${Math.round(probe.afterUnreserved)}).`,
  );
  return { fixups, warnings, mutated: true, rollbackFailed: false };
}
