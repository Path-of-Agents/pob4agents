// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, readOptionalBoolean, readStringOr } from "@pob4agents/core";
import { checkInputItemRaw } from "@pob4agents/game-data";
import { classifyInvalidItemBaseError, type SnapshotWorker } from "@pob4agents/lua-bridge";
import type { CarriedGrantedSkill, DroppedGrantedSkill, WhatIfOpResult } from "@pob4agents/schema";
import { readInteger, readRecord, readRecordArray, readStringArray } from "../worker_adapter.js";
import {
  fetchEquippedSlotRaw,
  normalizeCanonicalBuildRaw,
  normalizeItemTextForCompare,
  slotEquippedId,
} from "./helpers.js";

export interface InternalOpOutcome {
  readonly op: WhatIfOpResult;
  readonly changed: boolean;
  readonly noOpReason?: string | undefined;
}

function parseCarriedGrantedSkills(res: Readonly<Record<string, unknown>>): CarriedGrantedSkill[] {
  const out: CarriedGrantedSkill[] = [];
  for (const raw of readRecordArray(res, "carriedGrantedSkills")) {
    const skillId = readStringOr(raw, "skillId").trim();
    const skillName = readStringOr(raw, "skillName").trim() || skillId;
    const groupIndex = readInteger(raw, "groupIndex", 0);
    if (skillId.length === 0 || skillName.length === 0 || groupIndex <= 0) {
      continue;
    }
    const slot = readStringOr(raw, "slot").trim() || undefined;
    const oldSource = readStringOr(raw, "oldSource").trim() || undefined;
    const newSource = readStringOr(raw, "newSource").trim() || undefined;
    const supports = readStringArray(raw, "supports");
    const supportCount = Math.max(0, readInteger(raw, "supportCount", supports.length));
    const preservedIncludeInFullDPS = readOptionalBoolean(raw, "preservedIncludeInFullDPS");
    out.push({
      ...(slot !== undefined ? { slot } : {}),
      skillId,
      skillName,
      ...(oldSource !== undefined ? { oldSource } : {}),
      ...(newSource !== undefined ? { newSource } : {}),
      groupIndex,
      supportCount,
      supports,
      ...(preservedIncludeInFullDPS !== undefined ? { preservedIncludeInFullDPS } : {}),
    });
  }
  return out;
}

function parseDroppedGrantedSkills(res: Readonly<Record<string, unknown>>): DroppedGrantedSkill[] {
  const out: DroppedGrantedSkill[] = [];
  for (const raw of readRecordArray(res, "droppedGrantedSkills")) {
    const skillId = readStringOr(raw, "skillId").trim();
    const skillName = readStringOr(raw, "skillName").trim() || skillId;
    if (skillId.length === 0 || skillName.length === 0) {
      continue;
    }
    const slot = readStringOr(raw, "slot").trim() || undefined;
    const oldSource = readStringOr(raw, "oldSource").trim() || undefined;
    const oldGroupIndex = readInteger(raw, "oldGroupIndex", 0);
    const lostSupports = readStringArray(raw, "lostSupports");
    const wasMainSocketGroup = readOptionalBoolean(raw, "wasMainSocketGroup");
    const wasIncludeInFullDPS = readOptionalBoolean(raw, "wasIncludeInFullDPS");
    out.push({
      ...(slot !== undefined ? { slot } : {}),
      skillId,
      skillName,
      ...(oldSource !== undefined ? { oldSource } : {}),
      ...(oldGroupIndex > 0 ? { oldGroupIndex } : {}),
      lostSupports,
      ...(wasMainSocketGroup !== undefined ? { wasMainSocketGroup } : {}),
      ...(wasIncludeInFullDPS !== undefined ? { wasIncludeInFullDPS } : {}),
    });
  }
  return out;
}

export async function applyEquipItemOp(
  worker: SnapshotWorker,
  rawInput: string,
  slot: string | undefined,
): Promise<InternalOpOutcome> {
  const rawItem = rawInput.trim();
  checkInputItemRaw(rawItem);

  let listingBefore: Record<string, unknown> | undefined;
  try {
    listingBefore = await worker.call("list_items", {});
  } catch {
    listingBefore = undefined;
  }

  let prevEquipped: { readonly selId: number; readonly raw: string } | undefined;
  if (slot !== undefined && listingBefore !== undefined) {
    prevEquipped = await fetchEquippedSlotRaw(worker, slot, listingBefore);
    if (
      prevEquipped.selId > 0 &&
      prevEquipped.raw.length > 0 &&
      normalizeItemTextForCompare(prevEquipped.raw) === normalizeItemTextForCompare(rawItem)
    ) {
      return {
        changed: false,
        noOpReason: `Slot '${slot}' already has an identical item equipped (itemId=${prevEquipped.selId}; POE2-NO-OP).`,
        op: {
          op: "equip_item",
          applied: false,
          noOp: true,
          detail: `slot=${slot} already has identical item equipped (itemId=${prevEquipped.selId})`,
        },
      };
    }
  }

  let addRes: Record<string, unknown>;
  try {
    addRes = await worker.call("add_item", {
      raw: rawItem,
      ...(slot !== undefined ? { slotName: slot } : {}),
    });
  } catch (error) {
    const classified = classifyInvalidItemBaseError(error, rawItem);
    if (classified !== null) {
      throw classified;
    }
    throw error;
  }
  if (addRes.noOp === true || addRes.changed === false) {
    return {
      changed: false,
      noOpReason: `equip_item in slot '${slot ?? "auto"}' reported no-op (POE2-NO-OP).`,
      op: { op: "equip_item", applied: false, noOp: true, detail: `slot=${slot ?? "auto"} no-op` },
    };
  }

  const itemObj = readRecord(addRes, "item");
  const itemId = readInteger(itemObj, "id", 0) || readInteger(addRes, "id", 0);
  if (itemId <= 0) {
    throw new AppError(
      "POE2-BRIDGE-ERROR",
      "BridgeError",
      "Failed to add item for what-if: bridge did not return an item ID.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const carriedGrantedSkills: CarriedGrantedSkill[] = parseCarriedGrantedSkills(addRes);
  const droppedGrantedSkills: DroppedGrantedSkill[] = parseDroppedGrantedSkills(addRes);
  if (slot !== undefined) {
    const slots = readRecordArray(addRes, "slots");
    if (slots.length > 0 && slotEquippedId(slots, slot) !== itemId) {
      const equipRes = await worker.call("equip_item", { id: itemId, slotName: slot });
      carriedGrantedSkills.push(...parseCarriedGrantedSkills(equipRes));
      droppedGrantedSkills.push(...parseDroppedGrantedSkills(equipRes));
    }
  }

  const usedIn = readRecord(itemObj, "usedIn");
  const effSlot =
    slot ?? (readStringOr(usedIn, "slot") || readStringOr(itemObj, "primarySlot") || undefined);
  if (effSlot !== undefined) {
    const prev =
      prevEquipped ??
      (listingBefore !== undefined
        ? await fetchEquippedSlotRaw(worker, effSlot, listingBefore)
        : undefined);
    if (prev !== undefined && prev.selId > 0 && prev.raw.length > 0) {
      let newRaw = readStringOr(itemObj, "raw");
      if (newRaw.length === 0) {
        try {
          newRaw = readStringOr(await worker.call("item_raw", { id: itemId }), "raw");
        } catch {
          newRaw = "";
        }
      }
      if (
        newRaw.length > 0 &&
        normalizeCanonicalBuildRaw(prev.raw) === normalizeCanonicalBuildRaw(newRaw)
      ) {
        return {
          changed: false,
          noOpReason: `Slot '${effSlot}' already has an identical item equipped (itemId=${prev.selId}; POE2-NO-OP).`,
          op: {
            op: "equip_item",
            applied: false,
            noOp: true,
            detail: `slot=${effSlot} canonical item unchanged (itemId=${prev.selId})`,
          },
        };
      }
    }
  }

  return {
    changed: true,
    op: {
      op: "equip_item",
      applied: true,
      noOp: false,
      detail: `slot=${effSlot ?? "auto"} itemId=${itemId}`,
      ...(carriedGrantedSkills.length > 0 ? { carriedGrantedSkills } : {}),
      ...(droppedGrantedSkills.length > 0 ? { droppedGrantedSkills } : {}),
    },
  };
}
