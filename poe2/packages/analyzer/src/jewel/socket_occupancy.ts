// SPDX-License-Identifier: GPL-3.0-only
import { readOptionalNumber, readStringOr } from "@pob4agents/core";
import type { RuntimeTreeTopology } from "./topology.js";

const JEWEL_SLOT_NODE_RE = /^Jewel\s+(\d+)$/i;

export interface SocketOccupancySummary {
  readonly occupiedSocketIds: ReadonlySet<number>;
  readonly occupiedUniqueSocketIds: ReadonlySet<number>;
  readonly splitPersonalitySocketIds: ReadonlySet<number>;
  readonly occupiedSocketNames: ReadonlyMap<number, string>;
  readonly emptySocketIds: ReadonlySet<number>;
  readonly allocatedTotal: number;
  readonly allocatedOccupied: number;
  readonly allocatedEmptyIds: readonly number[];
}

export interface SocketOccupancyItemsInput {
  readonly items: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly slots: ReadonlyArray<Readonly<Record<string, unknown>>>;
}

export function extractJewelSlotNodeId(slot: Readonly<Record<string, unknown>>): number | null {
  const rawNodeId = readOptionalNumber(slot, "nodeId");
  if (rawNodeId !== undefined && rawNodeId > 0) {
    return Math.trunc(rawNodeId);
  }
  const slotName = readStringOr(slot, "name");
  const match = JEWEL_SLOT_NODE_RE.exec(slotName);
  if (match?.[1] !== undefined) {
    return Number.parseInt(match[1], 10);
  }
  return null;
}

export function detectSocketOccupancyFromItems<T extends SocketOccupancyItemsInput>(
  itemsRes: T | null,
  topology: RuntimeTreeTopology,
  allocatedIds: readonly number[],
): SocketOccupancySummary {
  const allocSet = new Set<number>(allocatedIds);
  const allocSockets = topology.jewelSockets
    .filter((s) => allocSet.has(s.nodeId))
    .map((s) => s.nodeId);
  const occupied = new Set<number>();
  const occupiedUnique = new Set<number>();
  const splitPersonality = new Set<number>();
  const occupiedNames = new Map<number, string>();

  if (itemsRes !== null) {
    const itemsById = new Map<number, Readonly<Record<string, unknown>>>();
    for (const it of itemsRes.items) {
      const id = readOptionalNumber(it, "id");
      if (id !== undefined && id > 0) {
        itemsById.set(Math.trunc(id), it);
      }
    }
    for (const sl of itemsRes.slots) {
      if (sl.inactive === true) {
        continue;
      }
      const socketNodeId = extractJewelSlotNodeId(sl);
      if (socketNodeId === null || !allocSet.has(socketNodeId)) {
        continue;
      }
      const selId =
        readOptionalNumber(sl, "selItemId") ??
        readOptionalNumber(sl, "selectedId") ??
        readOptionalNumber(sl, "itemId") ??
        0;
      if (selId > 0) {
        occupied.add(socketNodeId);
        const item = itemsById.get(Math.trunc(selId));
        if (item !== undefined) {
          const itemName =
            readStringOr(item, "name").trim() || readStringOr(item, "baseName").trim();
          const rarity = readStringOr(item, "rarity").trim().toUpperCase();
          const raw = readStringOr(item, "raw");
          if (itemName.length > 0) {
            occupiedNames.set(socketNodeId, itemName);
          }
          if (rarity === "UNIQUE" || /^Rarity:\s*UNIQUE\b/im.test(raw)) {
            occupiedUnique.add(socketNodeId);
          }
          if (
            itemName.toLowerCase().includes("split personality") ||
            /\bsplit personality\b/i.test(raw)
          ) {
            splitPersonality.add(socketNodeId);
          }
        }
      }
    }
  }

  const emptyIds = allocSockets.filter((id) => !occupied.has(id)).sort((a, b) => a - b);
  return {
    occupiedSocketIds: occupied,
    occupiedUniqueSocketIds: occupiedUnique,
    splitPersonalitySocketIds: splitPersonality,
    occupiedSocketNames: occupiedNames,
    emptySocketIds: new Set<number>(emptyIds),
    allocatedTotal: allocSockets.length,
    allocatedOccupied: occupied.size,
    allocatedEmptyIds: emptyIds,
  };
}
