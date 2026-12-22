// SPDX-License-Identifier: GPL-3.0-only

import {
  type EquippedItemRawTuple,
  type ResOverrideScanResult,
  scanResOverrideLinesInItems,
} from "@pob4agents/build-import/pure";
import { readStringOr } from "@pob4agents/core";
import { isToggleableActiveItemSlot } from "@pob4agents/game-data";
import { type AnalyzerWorker, readInteger, readRecordArray } from "../worker_adapter.js";
import type { EquippedItemDetail } from "./flask_synergy.js";

export interface CollectEquippedItemOptions {
  readonly strict?: boolean | undefined;
}

/** Collect equipped item metadata and raw text from `list_items` (fetching `item_raw` when absent). */
export async function collectEquippedItemRecords(
  worker: AnalyzerWorker,
  preloadedListing?: Readonly<Record<string, unknown>>,
  options: CollectEquippedItemOptions = {},
): Promise<readonly EquippedItemDetail[]> {
  const strict = options.strict === true;
  const equipped: EquippedItemDetail[] = [];
  let listing: Readonly<Record<string, unknown>> = {};
  if (preloadedListing !== undefined) {
    listing = preloadedListing;
  } else if (strict) {
    listing = await worker.call("list_items", {});
  } else {
    try {
      listing = await worker.call("list_items", {});
    } catch {
      listing = {};
    }
  }

  const slots = readRecordArray(listing, "slots");
  const items = readRecordArray(listing, "items");
  if (slots.length > 0 && items.length > 0) {
    const byId = new Map<number, Record<string, unknown>>();
    for (const item of items) {
      const id = readInteger(item, "id", 0);
      if (id > 0) {
        byId.set(id, item);
      }
    }
    for (const sl of slots) {
      const slotName = readStringOr(sl, "name").trim();
      const selId =
        readInteger(sl, "selItemId", 0) ||
        readInteger(sl, "selectedId", 0) ||
        readInteger(sl, "itemId", 0);
      if (slotName.length === 0 || selId <= 0) {
        continue;
      }
      const meta = byId.get(selId);
      if (meta === undefined) {
        continue;
      }
      let rawText = readStringOr(meta, "raw");
      if (rawText.length === 0) {
        if (strict) {
          const rawRes = await worker.call("item_raw", { id: selId });
          rawText = readStringOr(rawRes, "raw");
        } else {
          try {
            const rawRes = await worker.call("item_raw", { id: selId });
            rawText = readStringOr(rawRes, "raw");
          } catch {
            rawText = "";
          }
        }
      }
      const nameZh =
        readStringOr(meta, "nameZh").trim() || readStringOr(meta, "itemNameZh").trim() || undefined;
      const inactive = sl.inactive === true ? true : undefined;
      const shown = typeof sl.shown === "boolean" ? sl.shown : undefined;
      const active =
        isToggleableActiveItemSlot(slotName) && typeof sl.active === "boolean"
          ? sl.active
          : undefined;
      equipped.push({
        slotName,
        itemName:
          readStringOr(meta, "name") ||
          readStringOr(meta, "title") ||
          readStringOr(meta, "baseName") ||
          `Item #${selId}`,
        baseName: readStringOr(meta, "baseName"),
        ...(nameZh !== undefined ? { nameZh } : {}),
        rarity: readStringOr(meta, "rarity"),
        type: readStringOr(meta, "type"),
        rawText,
        ...(inactive !== undefined ? { inactive } : {}),
        ...(shown !== undefined ? { shown } : {}),
        ...(active !== undefined ? { active } : {}),
      });
    }
  }
  return equipped;
}

/** Scan the slot's equipped items (from `list_items`) for `X Resistance is N%` lines. */
export async function detectWorkerResOverrideLines(
  worker: AnalyzerWorker,
  preloadedListing?: Readonly<Record<string, unknown>>,
): Promise<ResOverrideScanResult> {
  const details = await collectEquippedItemRecords(worker, preloadedListing);
  const equipped: EquippedItemRawTuple[] = details
    .filter((d) => d.rawText.length > 0)
    .map((d) => ({ slotName: d.slotName, itemName: d.itemName, rawText: d.rawText }));
  return scanResOverrideLinesInItems(equipped);
}
