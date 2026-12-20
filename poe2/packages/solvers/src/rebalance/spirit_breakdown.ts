// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
} from "@pob4agents/core";

export interface CurrentSpiritReservation {
  readonly groupIndex: number;
  readonly label: string;
  readonly labelZh?: string | undefined;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly isSupport: boolean;
  readonly spiritCost: number;
  readonly totalGroupSpiritCost?: number | undefined;
  readonly noReservation?: boolean | undefined;
  readonly fromItem?: boolean | undefined;
  readonly sourceSlot?: string | undefined;
  readonly sourceItemName?: string | undefined;
  readonly sourceItemNameZh?: string | undefined;
  readonly reservedPercent?: number | undefined;
  readonly set1?: boolean | undefined;
  readonly set2?: boolean | undefined;
  readonly set3?: boolean | undefined;
  readonly reservesInAllWeaponSets?: boolean | undefined;
}

export interface WeaponSetSpiritSnapshot {
  readonly weaponSet: 1 | 2 | 3;
  readonly populated: boolean;
  readonly spiritTotal: number;
  readonly spiritUnreserved?: number | undefined;
}

export type SpiritOverloadClassification =
  | "all_weapon_sets_overloaded"
  | "duplicate_and_dual_weapon_set"
  | "duplicate_free_resolves"
  | "duplicate_free_partial"
  | "dual_weapon_set_possible_false_positive"
  | "overloaded";

export interface SpiritOverloadContextInput {
  readonly spiritTotal: number;
  readonly spiritUnreserved: number;
  readonly reservations: readonly CurrentSpiritReservation[];
  readonly ws2Populated: boolean;
  readonly ws2TreeConfigured?: boolean | undefined;
  readonly ws3Populated?: boolean | undefined;
  readonly ws3TreeConfigured?: boolean | undefined;
  readonly weaponSetSnapshots?: readonly WeaponSetSpiritSnapshot[] | undefined;
}

export interface SpiritOverloadContextResult {
  readonly severity: "critical" | "warning";
  readonly classification: SpiritOverloadClassification;
  readonly message: string;
  readonly duplicateFreeGroups: readonly DuplicateSpiritGroupHint[];
  readonly totalRecoverableSpirit: number;
  readonly unreservedAfterDedup: number;
  readonly ws2Populated: boolean;
  readonly ws2TreeConfigured?: boolean | undefined;
  readonly ws3Populated?: boolean | undefined;
  readonly ws3TreeConfigured?: boolean | undefined;
  readonly allWeaponSetReservedSpirit?: number | undefined;
  readonly allWeaponSetSkills?: readonly string[] | undefined;
  readonly overloadedWeaponSets?: readonly (1 | 2 | 3)[] | undefined;
}

export interface DuplicateSpiritGroupHint {
  readonly skillName: string;
  readonly skillNameZh?: string | undefined;
  readonly manualGroupIndex: number;
  readonly manualLabel: string;
  readonly freeGroupIndex: number;
  readonly freeLabel: string;
  readonly freeSourceSlot?: string | undefined;
  readonly recoverableSpirit: number;
  readonly unreservedAfterDedup: number;
}

/**
 * Parse engine-reported Spirit reservation entries (from `get_spirit_breakdown` or
 * `deep_audit_probe.spirit.reservations`) into flat `CurrentSpiritReservation` items
 * preserving exact engine `reservedFlat` / `totalGroupReservedFlat` values, `noReservation`
 * flags, and linked Spirit supports.
 */
export function parseEngineSpiritReservations(rawEntries: unknown): CurrentSpiritReservation[] {
  if (!isUnknownArray(rawEntries)) {
    return [];
  }
  const out: CurrentSpiritReservation[] = [];
  for (const item of rawEntries) {
    if (!isRecord(item)) {
      continue;
    }
    const name = readNonBlankString(item, "name");
    if (name === undefined) {
      continue;
    }
    const groupIndex = Math.max(0, Math.trunc(readOptionalNumber(item, "groupIndex") ?? 0));
    const label = readNonBlankString(item, "label") ?? name;
    const labelZh = readNonBlankString(item, "labelZh");
    const nameZh = readNonBlankString(item, "nameZh");
    const reservedFlat = Math.max(0, Math.round(readOptionalNumber(item, "reservedFlat") ?? 0));
    const rawGroupTotal = readOptionalNumber(item, "totalGroupReservedFlat");
    const totalGroupSpiritCost =
      rawGroupTotal !== undefined ? Math.max(0, Math.round(rawGroupTotal)) : undefined;
    const noReservation = readOptionalBoolean(item, "noReservation") === true;
    const fromItem = readOptionalBoolean(item, "fromItem") === true;
    const sourceSlot = readNonBlankString(item, "sourceSlot");
    const sourceItemName = readNonBlankString(item, "sourceItemName");
    const sourceItemNameZh = readNonBlankString(item, "sourceItemNameZh");
    const reservedPercent = readOptionalNumber(item, "reservedPercent");
    const set1 = readOptionalBoolean(item, "set1");
    const set2 = readOptionalBoolean(item, "set2");
    const set3 = readOptionalBoolean(item, "set3");
    const reservesInAllWeaponSets = readOptionalBoolean(item, "reservesInAllWeaponSets");

    out.push({
      groupIndex,
      label,
      ...(labelZh !== undefined ? { labelZh } : {}),
      name,
      ...(nameZh !== undefined ? { nameZh } : {}),
      isSupport: false,
      spiritCost: reservedFlat,
      ...(totalGroupSpiritCost !== undefined ? { totalGroupSpiritCost } : {}),
      ...(noReservation ? { noReservation: true } : {}),
      ...(fromItem ? { fromItem: true } : {}),
      ...(sourceSlot !== undefined ? { sourceSlot } : {}),
      ...(sourceItemName !== undefined ? { sourceItemName } : {}),
      ...(sourceItemNameZh !== undefined ? { sourceItemNameZh } : {}),
      ...(reservedPercent !== undefined && reservedPercent > 0 ? { reservedPercent } : {}),
      ...(set1 !== undefined ? { set1 } : {}),
      ...(set2 !== undefined ? { set2 } : {}),
      ...(set3 !== undefined ? { set3 } : {}),
      ...(reservesInAllWeaponSets !== undefined ? { reservesInAllWeaponSets } : {}),
    });

    if (isUnknownArray(item.supports)) {
      for (const sup of item.supports) {
        if (!isRecord(sup)) {
          continue;
        }
        const supName = readNonBlankString(sup, "name");
        const supNameZh = readNonBlankString(sup, "nameZh");
        const supCost = Math.max(0, Math.round(readOptionalNumber(sup, "reservedFlat") ?? 0));
        if (supName !== undefined && supCost > 0) {
          out.push({
            groupIndex,
            label,
            ...(labelZh !== undefined ? { labelZh } : {}),
            name: supName,
            ...(supNameZh !== undefined ? { nameZh: supNameZh } : {}),
            isSupport: true,
            spiritCost: supCost,
          });
        }
      }
    }
  }
  return out;
}

/**
 * Detect manual Spirit-reserving active skills that duplicate an item-granted
 * `noReservation=true` free copy of the same skill (e.g. Absent/Lament/Portent Amulet).
 * Aggregates active + linked Spirit support costs for the manual group (preferring engine
 * `totalGroupSpiritCost` when provided).
 */
export function detectDuplicateFreeSpiritGroups(
  reservations: readonly CurrentSpiritReservation[],
  spiritUnreserved: number,
): DuplicateSpiritGroupHint[] {
  const freeByName = new Map<string, CurrentSpiritReservation>();
  for (const res of reservations) {
    if (res.isSupport || res.noReservation !== true || res.spiritCost > 0) {
      continue;
    }
    const key = res.name.trim().toLowerCase();
    if (key.length > 0 && !freeByName.has(key)) {
      freeByName.set(key, res);
    }
  }
  if (freeByName.size === 0) {
    return [];
  }
  const groupSumByIndex = new Map<number, number>();
  for (const res of reservations) {
    if (res.groupIndex > 0) {
      groupSumByIndex.set(
        res.groupIndex,
        (groupSumByIndex.get(res.groupIndex) ?? 0) + res.spiritCost,
      );
    }
  }
  const seenManualGroups = new Set<number>();
  const hints: DuplicateSpiritGroupHint[] = [];
  for (const res of reservations) {
    if (res.isSupport || res.noReservation === true) {
      continue;
    }
    const key = res.name.trim().toLowerCase();
    const freeCopy = freeByName.get(key);
    if (freeCopy === undefined || freeCopy.groupIndex === res.groupIndex) {
      continue;
    }
    if (res.groupIndex > 0 && seenManualGroups.has(res.groupIndex)) {
      continue;
    }
    const summedGroup =
      res.groupIndex > 0 ? (groupSumByIndex.get(res.groupIndex) ?? res.spiritCost) : res.spiritCost;
    const recoverableSpirit =
      res.totalGroupSpiritCost !== undefined && res.totalGroupSpiritCost > 0
        ? res.totalGroupSpiritCost
        : summedGroup;
    if (recoverableSpirit <= 0) {
      continue;
    }
    if (res.groupIndex > 0) {
      seenManualGroups.add(res.groupIndex);
    }
    const skillNameZh = res.nameZh ?? freeCopy.nameZh;
    hints.push({
      skillName: res.name,
      ...(skillNameZh !== undefined ? { skillNameZh } : {}),
      manualGroupIndex: res.groupIndex,
      manualLabel: res.label,
      freeGroupIndex: freeCopy.groupIndex,
      freeLabel: freeCopy.label,
      ...(freeCopy.sourceSlot !== undefined ? { freeSourceSlot: freeCopy.sourceSlot } : {}),
      recoverableSpirit,
      unreservedAfterDedup: spiritUnreserved + recoverableSpirit,
    });
  }
  return hints;
}

function summarizeAllWeaponSetReservations(
  reservations: readonly CurrentSpiritReservation[],
  dupManualGroups: ReadonlySet<number>,
): {
  readonly reservedSpirit: number;
  readonly skillNames: readonly string[];
  readonly allNonDupReservingAreMandatory: boolean;
} {
  const groupSumByIndex = new Map<number, number>();
  for (const res of reservations) {
    if (res.groupIndex > 0) {
      groupSumByIndex.set(
        res.groupIndex,
        (groupSumByIndex.get(res.groupIndex) ?? 0) + res.spiritCost,
      );
    }
  }
  const seenGroups = new Set<number>();
  const skillNames: string[] = [];
  let reservedSpirit = 0;
  let nonDupActiveCount = 0;
  let nonDupMandatoryCount = 0;
  for (const res of reservations) {
    if (res.isSupport || res.noReservation === true) {
      continue;
    }
    if (res.groupIndex > 0 && dupManualGroups.has(res.groupIndex)) {
      continue;
    }
    const cost =
      res.totalGroupSpiritCost !== undefined && res.totalGroupSpiritCost > 0
        ? res.totalGroupSpiritCost
        : res.groupIndex > 0
          ? (groupSumByIndex.get(res.groupIndex) ?? res.spiritCost)
          : res.spiritCost;
    if (cost <= 0) {
      continue;
    }
    if (res.groupIndex > 0) {
      if (seenGroups.has(res.groupIndex)) {
        continue;
      }
      seenGroups.add(res.groupIndex);
    }
    nonDupActiveCount += 1;
    if (res.reservesInAllWeaponSets === true) {
      nonDupMandatoryCount += 1;
      reservedSpirit += cost;
      skillNames.push(res.name);
    }
  }
  return {
    reservedSpirit,
    skillNames,
    allNonDupReservingAreMandatory:
      nonDupActiveCount > 0 && nonDupMandatoryCount === nonDupActiveCount,
  };
}

/**
 * Classify a Spirit overload finding across single-weapon-set, duplicate free item-granted
 * skill, dual/triple weapon sets (`ws2Populated` / `ws3Populated`), and PoE2 native
 * `display_skill_reserves_in_all_weapon_sets` skills. Skills that reserve in all weapon sets
 * can never be offloaded to another weapon set, so overloading any populated weapon set stays
 * `critical` rather than downgrading to a multi-weapon-set warning.
 */
export function classifySpiritOverloadContext(
  input: SpiritOverloadContextInput,
): SpiritOverloadContextResult {
  const { spiritTotal, spiritUnreserved, reservations, ws2Populated } = input;
  const ws2TreeConfigured = input.ws2TreeConfigured === true;
  const ws3Populated = input.ws3Populated === true;
  const ws3TreeConfigured = input.ws3TreeConfigured === true;
  const multiWsPopulated = ws2Populated || ws3Populated;

  const duplicateFreeGroups = detectDuplicateFreeSpiritGroups(reservations, spiritUnreserved);
  const totalRecoverableSpirit = duplicateFreeGroups.reduce(
    (acc, dup) => acc + dup.recoverableSpirit,
    0,
  );
  const unreservedAfterDedup = spiritUnreserved + totalRecoverableSpirit;
  const dupManualGroups = new Set<number>(
    duplicateFreeGroups.map((d) => d.manualGroupIndex).filter((g) => g > 0),
  );
  const allWs = summarizeAllWeaponSetReservations(reservations, dupManualGroups);
  const overloadedWeaponSets: (1 | 2 | 3)[] = [];
  if (allWs.reservedSpirit > 0) {
    for (const snap of input.weaponSetSnapshots ?? []) {
      if (snap.populated && allWs.reservedSpirit > snap.spiritTotal) {
        overloadedWeaponSets.push(snap.weaponSet);
      }
    }
  }
  const allWsOverloadsAnySet =
    allWs.reservedSpirit > 0 &&
    (allWs.reservedSpirit > spiritTotal ||
      overloadedWeaponSets.length > 0 ||
      (unreservedAfterDedup < 0 && allWs.allNonDupReservingAreMandatory));

  const dupSummary = duplicateFreeGroups
    .map((dup) => {
      const slotTag = dup.freeSourceSlot !== undefined ? ` [${dup.freeSourceSlot}]` : "";
      return `delete manual Group #${dup.manualGroupIndex} ${dup.skillName} (duplicates item-granted Group #${dup.freeGroupIndex}${slotTag}, recovers ${dup.recoverableSpirit} Spirit)`;
    })
    .join("; ");
  const afterText =
    unreservedAfterDedup >= 0
      ? `+${unreservedAfterDedup.toFixed(0)}`
      : unreservedAfterDedup.toFixed(0);
  const ws3Fields = {
    ...(ws3Populated ? { ws3Populated: true } : {}),
    ...(ws3TreeConfigured ? { ws3TreeConfigured: true } : {}),
  };

  if (allWsOverloadsAnySet) {
    const setsLabel =
      overloadedWeaponSets.length > 0
        ? ` on populated weapon set(s) ${overloadedWeaponSets.map((n) => `WS${n}`).join(", ")}`
        : "";
    const dupNote =
      duplicateFreeGroups.length > 0
        ? ` Duplicate free skill(s) also found: ${dupSummary} (after dedup: ${afterText}).`
        : "";
    return {
      severity: "critical",
      classification: "all_weapon_sets_overloaded",
      message: `Spirit is overloaded (${spiritUnreserved.toFixed(0)} unreserved / ${spiritTotal.toFixed(0)} total)${setsLabel}: skill(s) reserving in ALL weapon sets (${allWs.skillNames.join(", ")}, ${allWs.reservedSpirit} Spirit) cannot be disabled on inactive weapon sets, so overload severity is not downgraded.${dupNote}`,
      duplicateFreeGroups,
      totalRecoverableSpirit,
      unreservedAfterDedup,
      ws2Populated,
      ...(ws2TreeConfigured ? { ws2TreeConfigured: true } : {}),
      ...ws3Fields,
      allWeaponSetReservedSpirit: allWs.reservedSpirit,
      allWeaponSetSkills: allWs.skillNames,
      ...(overloadedWeaponSets.length > 0 ? { overloadedWeaponSets } : {}),
    };
  }

  const wsScopeText = ws3Populated ? "WS1/WS2/WS3" : "WS1/WS2";
  const wsCompareText = ws3Populated ? "WS1/WS2/WS3" : "WS1 vs WS2";
  const wsPopLabel =
    ws2Populated && ws3Populated
      ? "Weapon Sets 2 and 3 are populated"
      : ws3Populated
        ? "Weapon Set 3 is populated"
        : "Weapon Set 2 is populated";

  if (duplicateFreeGroups.length > 0 && multiWsPopulated) {
    const resolvedNote =
      unreservedAfterDedup >= 0
        ? `removing duplicate group(s) restores Spirit to ${afterText} (legal)`
        : `removing duplicate group(s) leaves ${afterText} unreserved`;
    return {
      severity: "warning",
      classification: "duplicate_and_dual_weapon_set",
      message: `Spirit shows negative (${spiritUnreserved.toFixed(0)} unreserved / ${spiritTotal.toFixed(0)} total). Duplicate free item-granted skill(s) detected: ${dupSummary} (${resolvedNote}). Also note ${wsPopLabel}: PoB2 does not yet toggle generic persistent Spirit skills separately per ${wsScopeText}, so imports often stack both sets' auras into a false-positive negative Spirit balance — confirm active auras per weapon set with the user before treating any remaining deficit as a hard overload.`,
      duplicateFreeGroups,
      totalRecoverableSpirit,
      unreservedAfterDedup,
      ws2Populated,
      ...ws3Fields,
    };
  }

  if (duplicateFreeGroups.length > 0) {
    const resolvedByDedup = unreservedAfterDedup >= 0;
    return {
      severity: resolvedByDedup ? "warning" : "critical",
      classification: resolvedByDedup ? "duplicate_free_resolves" : "duplicate_free_partial",
      message: resolvedByDedup
        ? `Spirit appears overloaded (${spiritUnreserved.toFixed(0)} unreserved / ${spiritTotal.toFixed(0)} total), caused by duplicate manual + item-granted free skill(s): ${dupSummary}; deleting the manual duplicate(s) restores unreserved Spirit to ${afterText} (legal).`
        : `Spirit is overloaded (${spiritUnreserved.toFixed(0)} unreserved / ${spiritTotal.toFixed(0)} total). Duplicate manual + item-granted free skill(s) detected: ${dupSummary}; deleting them recovers ${totalRecoverableSpirit} Spirit (to ${afterText}), leaving a remaining deficit.`,
      duplicateFreeGroups,
      totalRecoverableSpirit,
      unreservedAfterDedup,
      ws2Populated: false,
      ...ws3Fields,
    };
  }

  if (multiWsPopulated) {
    const popFlag =
      ws2Populated && ws3Populated
        ? "ws2Populated=true, ws3Populated=true"
        : ws3Populated
          ? "ws3Populated=true"
          : "ws2Populated=true";
    const buildKind = ws3Populated ? "multi-weapon-set" : "dual-weapon-set";
    return {
      severity: "warning",
      classification: "dual_weapon_set_possible_false_positive",
      message: `Spirit shows negative (${spiritUnreserved.toFixed(0)} unreserved / ${spiritTotal.toFixed(0)} total) on a ${buildKind} build (${popFlag}). PoB2 does not yet support toggling generic persistent Spirit skills separately for ${wsCompareText}, so imported builds often stack both sets' auras into a false-positive negative Spirit balance — confirm with the user which auras are enabled on each weapon set before declaring Spirit truly overloaded.`,
      duplicateFreeGroups: [],
      totalRecoverableSpirit: 0,
      unreservedAfterDedup: spiritUnreserved,
      ws2Populated,
      ...ws3Fields,
    };
  }

  const treeNote =
    ws2TreeConfigured && ws3TreeConfigured
      ? " (WS2/WS3 passive tree nodes are allocated, but no Swap/Set 3 weapon or exclusive skill is equipped, so overload severity is not downgraded.)"
      : ws3TreeConfigured
        ? " (WS3 passive tree nodes are allocated, but no Set 3 weapon or WS3-exclusive skill is equipped, so overload severity is not downgraded.)"
        : ws2TreeConfigured
          ? " (WS2 passive tree nodes are allocated, but no Swap weapon or WS2-exclusive skill is equipped, so overload severity is not downgraded.)"
          : "";
  return {
    severity: "critical",
    classification: "overloaded",
    message: `Spirit is overloaded (${spiritUnreserved.toFixed(0)} unreserved / ${spiritTotal.toFixed(0)} total).${treeNote}`,
    duplicateFreeGroups: [],
    totalRecoverableSpirit: 0,
    unreservedAfterDedup: spiritUnreserved,
    ws2Populated: false,
    ...(ws2TreeConfigured ? { ws2TreeConfigured: true } : {}),
    ...ws3Fields,
  };
}
