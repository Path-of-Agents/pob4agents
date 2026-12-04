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
