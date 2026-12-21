// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  readNonBlankString,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import type { WeGameTranslator } from "./translate.js";

/**
 * Parent equipment slots that natively own `Jewel Socket 1..6` in upstream PoB2
 * (`Classes/ItemsTab.lua:243-256`).
 */
const EQUIPMENT_JEWEL_PARENT_SLOTS: ReadonlySet<string> = new Set([
  "Weapon 1",
  "Weapon 2",
  "Weapon 1 Swap",
  "Weapon 2 Swap",
  "Weapon 1 Set 3",
  "Weapon 2 Set 3",
  "Helmet",
  "Gloves",
  "Body Armour",
  "Boots",
  "Belt",
  "Ring 1",
  "Ring 2",
  "Ring 3",
]);

const MAX_JEWEL_SOCKETS_PER_EQUIPMENT = 6;

const EQUIPMENT_JEWEL_BASES: ReadonlySet<string> = new Set([
  "Ruby",
  "Emerald",
  "Sapphire",
  "Diamond",
  "Time-Lost Ruby",
  "Time-Lost Emerald",
  "Time-Lost Sapphire",
  "Time-Lost Diamond",
  "Timeless Jewel",
]);

function isEquipmentJewelBase(translatedBase: string): boolean {
  return EQUIPMENT_JEWEL_BASES.has(translatedBase);
}

export interface PartitionedEquipmentSockets {
  readonly runeSocketCount: number;
  readonly jewelSocketCount: number;
  readonly runeNames: readonly string[];
  readonly socketedJewels: ReadonlyArray<{
    readonly jewelIndex: number;
    readonly item: Readonly<Record<string, unknown>>;
  }>;
}

function looksLikeJewelSocketedItem(
  child: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
): boolean {
  const rawBase =
    readNonBlankString(child, "baseType") ?? readNonBlankString(child, "typeLine") ?? "";
  if (rawBase.length === 0) {
    return false;
  }
  const res = translator.translateItemName(rawBase, false);
  return isEquipmentJewelBase(res.translated);
}

/**
 * Partitions an equipment item's `sockets` and `socketedItems` into Rune sockets (`S`) and
 * Jewel sockets (`J`), mirroring upstream PoB2 `Item.lua:567-579` and `ImportTab.lua:1454-1470`.
 */
export function partitionEquipmentSockets(
  item: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  warnings?: Set<string> | undefined,
  resolvedRawRunes?: Set<string> | undefined,
): PartitionedEquipmentSockets {
  const sockets = isUnknownArray(item.sockets) ? item.sockets : [];
  const socketedItems = isUnknownArray(item.socketedItems) ? item.socketedItems : [];

  let runeSocketCount = 0;
  let jewelSocketCount = 0;
  const runeNames: string[] = [];
  const socketedJewels: Array<{
    readonly jewelIndex: number;
    readonly item: Readonly<Record<string, unknown>>;
  }> = [];
  const consumedChildren = new Set<number>();
  const occupiedJewelIndices = new Set<number>();

  for (let idx = 0; idx < sockets.length; idx += 1) {
    const sock = sockets[idx];
    const childIdx = socketedItems.findIndex(
      (r, i) => !consumedChildren.has(i) && isRecord(r) && readOptionalNumber(r, "socket") === idx,
    );
    const child = childIdx >= 0 ? socketedItems[childIdx] : undefined;
    const childRecord = isRecord(child) ? child : null;
    if (childIdx >= 0) {
      consumedChildren.add(childIdx);
    }

    const isJewelSock =
      (isRecord(sock) && readOptionalString(sock, "type") === "jewel") ||
      (childRecord !== null && looksLikeJewelSocketedItem(childRecord, translator));

    if (isJewelSock) {
      jewelSocketCount += 1;
      if (childRecord !== null) {
        occupiedJewelIndices.add(jewelSocketCount);
        socketedJewels.push({ jewelIndex: jewelSocketCount, item: childRecord });
      }
      continue;
    }

    runeSocketCount += 1;
    if (childRecord !== null) {
      const rawRune =
        readNonBlankString(childRecord, "baseType") ??
        readNonBlankString(childRecord, "typeLine") ??
        "";
      const runeRes = translator.translateRune(rawRune);
      if (runeRes.matched && runeRes.translated.length > 0 && resolvedRawRunes !== undefined) {
        resolvedRawRunes.add(rawRune.trim());
        resolvedRawRunes.add(runeRes.translated.trim());
      }
      if (!runeRes.matched && warnings !== undefined) {
        warnings.add(`Untranslated rune preserved: ${runeRes.translated}`);
      }
      if (runeRes.translated.length > 0) {
        runeNames.push(runeRes.translated);
      }
    }
  }

  // Handle any socketed jewels whose `socket` index was omitted or exceeded `sockets.length`,
  // filling the first unoccupied jewel socket before synthesizing an extra socket.
  for (let i = 0; i < socketedItems.length; i += 1) {
    if (consumedChildren.has(i)) {
      continue;
    }
    const child = socketedItems[i];
    if (!isRecord(child)) {
      continue;
    }
    if (readOptionalNumber(child, "frameType") === 4) {
      continue;
    }
    if (!looksLikeJewelSocketedItem(child, translator)) {
      if (warnings !== undefined) {
        const rawBase =
          readNonBlankString(child, "baseType") ?? readNonBlankString(child, "typeLine") ?? "";
        const label = rawBase.length > 0 ? rawBase : `index ${i}`;
        warnings.add(`Unrecognized socketed item omitted: ${label}`);
      }
      continue;
    }
    let freeIndex = 0;
    for (let slot = 1; slot <= jewelSocketCount; slot += 1) {
      if (!occupiedJewelIndices.has(slot)) {
        freeIndex = slot;
        break;
      }
    }
    if (freeIndex === 0) {
      jewelSocketCount += 1;
      freeIndex = jewelSocketCount;
    }
    occupiedJewelIndices.add(freeIndex);
    socketedJewels.push({ jewelIndex: freeIndex, item: child });
  }
  socketedJewels.sort((a, b) => a.jewelIndex - b.jewelIndex);

  return { runeSocketCount, jewelSocketCount, runeNames, socketedJewels };
}

export interface ExtractedEquipmentJewelBinding {
  readonly slotName: string;
  readonly item: Readonly<Record<string, unknown>>;
}

/**
 * Maps each equipment-socketed jewel to its native PoB2 `<Slot name="<parent> Jewel Socket <n>"/>`
 * slot (1..6 on supported parent slots), warning explicitly only on unsupported parent slots or >6.
 */
export function extractEquipmentJewelBindings(
  rawItem: Readonly<Record<string, unknown>>,
  parentSlotName: string,
  translator: WeGameTranslator,
  warnings: Set<string>,
): readonly ExtractedEquipmentJewelBinding[] {
  const partitioned = partitionEquipmentSockets(rawItem, translator);
  if (partitioned.socketedJewels.length === 0) {
    return [];
  }
  if (!EQUIPMENT_JEWEL_PARENT_SLOTS.has(parentSlotName)) {
    warnings.add(
      `Equipment-socketed jewel omitted: slot '${parentSlotName}' has no native PoB2 Jewel Socket slots.`,
    );
    return [];
  }
  const out: ExtractedEquipmentJewelBinding[] = [];
  for (const entry of partitioned.socketedJewels) {
    if (entry.jewelIndex < 1 || entry.jewelIndex > MAX_JEWEL_SOCKETS_PER_EQUIPMENT) {
      warnings.add(
        `Equipment-socketed jewel omitted: '${parentSlotName} Jewel Socket ${entry.jewelIndex}' exceeds PoB2 max ${MAX_JEWEL_SOCKETS_PER_EQUIPMENT}.`,
      );
      continue;
    }
    out.push({
      slotName: `${parentSlotName} Jewel Socket ${entry.jewelIndex}`,
      item: entry.item,
    });
  }
  return out;
}
