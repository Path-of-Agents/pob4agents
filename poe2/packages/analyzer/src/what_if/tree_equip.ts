// SPDX-License-Identifier: GPL-3.0-only
import { AppError, checkInputItemRaw, EXIT_CODES, ownValue, readStringOr } from "@pob4agents/core";
import type { SnapshotWorker } from "@pob4agents/lua-bridge";
import type { WhatIfOpResult } from "@pob4agents/schema";
import { readInteger, readNumberArray, readRecord, readRecordArray } from "../worker_adapter.js";
import {
  doesAttributeOverrideMatch,
  fetchEquippedSlotRaw,
  normalizeCanonicalBuildRaw,
  normalizeItemTextForCompare,
  readTreeSnapshotState,
  restoreFailedWeaponSetNodes,
  slotEquippedId,
} from "./helpers.js";
import type { WhatIfMutationSpec } from "./spec.js";

export interface InternalOpOutcome {
  readonly op: WhatIfOpResult;
  readonly changed: boolean;
  readonly noOpReason?: string | undefined;
}

const ATTR_MAP: Readonly<Record<string, 1 | 2 | 3>> = {
  str: 1,
  strength: 1,
  "1": 1,
  dex: 2,
  dexterity: 2,
  "2": 2,
  int: 3,
  intelligence: 3,
  "3": 3,
};

function hasTreeAllocationOrModeChanged(
  beforeAlloc: ReadonlySet<number>,
  beforeModes: Readonly<Record<string, unknown>>,
  afterAlloc: ReadonlySet<number>,
  afterModes: Readonly<Record<string, unknown>>,
): boolean {
  if (beforeAlloc.size !== afterAlloc.size) {
    return true;
  }
  for (const id of afterAlloc) {
    if (!beforeAlloc.has(id)) {
      return true;
    }
    if (readInteger(beforeModes, String(id), 0) !== readInteger(afterModes, String(id), 0)) {
      return true;
    }
  }
  for (const id of beforeAlloc) {
    if (!afterAlloc.has(id)) {
      return true;
    }
  }
  return false;
}

export async function applyTreeNodeOp(
  worker: SnapshotWorker,
  spec: WhatIfMutationSpec,
  applyFlag: boolean,
): Promise<InternalOpOutcome> {
  const nid = spec.treeNode ?? 0;
  const anointPreview = spec.anointPreview === true;
  const isRemove = spec.treeAction === "remove";
  if (anointPreview && applyFlag) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot combine --apply with --anoint-preview/--isolated-node: a disconnected node will be dropped on XML reload.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const pre = await readTreeSnapshotState(worker);
  const beforeAlloc = pre.allocatedNodes;
  const alreadyAlloc = beforeAlloc.has(nid);
  const existingNodeMode = readInteger(pre.nodeModes, String(nid), 0);
  const targetAllocMode = spec.allocMode ?? pre.allocMode ?? 0;

  // An already-allocated node on the main tree (allocMode=0) is active across both weapon sets,
  // and a node already matching targetAllocMode needs no change; never silently deallocate it.
  if (
    !isRemove &&
    alreadyAlloc &&
    (spec.allocMode === undefined || existingNodeMode === targetAllocMode || existingNodeMode === 0)
  ) {
    const scopeNote =
      existingNodeMode === 0 && spec.allocMode !== undefined && spec.allocMode !== 0
        ? `Passive node ${nid} is already allocated on the main tree (allocMode=0, active in both weapon sets); cannot reassign to allocMode=${targetAllocMode} without removing it first (POE2-NO-OP).`
        : `Passive node ${nid} is already allocated (allocMode=${existingNodeMode}); pass explicit remove to deallocate (POE2-NO-OP).`;
    return {
      changed: false,
      noOpReason: scopeNote,
      op: {
        op: "tree_click",
        applied: false,
        noOp: true,
        detail: `node ${nid} already allocated (allocMode=${existingNodeMode})`,
      },
    };
  }
  if (isRemove && !alreadyAlloc) {
    return {
      changed: false,
      noOpReason: `Passive node ${nid} is not currently allocated; cannot remove (POE2-NO-OP).`,
      op: {
        op: "tree_click",
        applied: false,
        noOp: true,
        detail: `node ${nid} not allocated`,
      },
    };
  }

  let isolated: Record<string, unknown> | undefined;
  let degradedWarning: string | undefined;
  try {
    isolated = await worker.call("eval_isolated_node", { id: nid });
  } catch (error) {
    degradedWarning = `[what-if-degraded] eval_isolated_node failed for node ${nid} (${error instanceof Error ? error.message : String(error)}).`;
  }
  const nodeName = (isolated ? readStringOr(isolated, "name") : "") || String(nid);

  if (anointPreview) {
    const tog = await worker.call("toggle_isolated_node", { id: nid });
    const rpcNoOp = tog.noOp === true || tog.changed === false;
    const opDir = readStringOr(tog, "op") || (alreadyAlloc ? "remove" : "add");
    return {
      changed: !rpcNoOp,
      noOpReason: rpcNoOp ? `toggle_isolated_node(${nid}) reported no-op (POE2-NO-OP).` : undefined,
      op: {
        op: "tree_click",
        applied: !rpcNoOp,
        noOp: rpcNoOp,
        detail: `isolated ${opDir} node ${nid} (${nodeName})`,
        connectivityWarning: `Anoint/isolated preview for node ${nid} (${nodeName}): evaluated without travel path.`,
        ...(degradedWarning !== undefined ? { degradedWarning } : {}),
      },
    };
  }

  // Genuine weapon-set reassignment (e.g. WS1 <-> WS2 or WS -> main): deallocate then reallocate
  // under targetAllocMode so `tree_click` switches the node mode instead of leaving it unallocated.
  const isWeaponSetSwitch =
    !isRemove &&
    alreadyAlloc &&
    spec.allocMode !== undefined &&
    existingNodeMode > 0 &&
    existingNodeMode !== targetAllocMode;
  let clickRes = await worker.call("tree_click", { id: nid });
  if (
    isWeaponSetSwitch &&
    !clickRes.blocked &&
    !clickRes.needsConfirm &&
    !clickRes.needsAttribute
  ) {
    const mid = await readTreeSnapshotState(worker);
    if (!mid.allocatedNodes.has(nid)) {
      clickRes = await worker.call("tree_click", { id: nid });
    }
  }
  const rpcNoOp = clickRes.noOp === true || clickRes.changed === false;
  const post = await readTreeSnapshotState(worker);
  const afterAlloc = post.allocatedNodes;
  const nodesDelta = afterAlloc.size - beforeAlloc.size;
  const effectiveChanged = hasTreeAllocationOrModeChanged(
    beforeAlloc,
    pre.nodeModes,
    afterAlloc,
    post.nodeModes,
  );
  const switchValid =
    !isWeaponSetSwitch ||
    (afterAlloc.has(nid) && readInteger(post.nodeModes, String(nid), 0) === targetAllocMode);
  const changed = !rpcNoOp && effectiveChanged && switchValid;

  let restoreWarn: string | undefined;
  if (isWeaponSetSwitch && !switchValid && !afterAlloc.has(nid)) {
    const unrestored = await restoreFailedWeaponSetNodes(
      worker,
      [{ id: nid, prevMode: existingNodeMode }],
      pre,
      targetAllocMode,
    );
    if (unrestored.length > 0) {
      restoreWarn = `Failed to restore node ${nid} to allocMode=${existingNodeMode} after aborted WS switch.`;
    }
  }

  let connWarn: string | undefined;
  if (clickRes.blocked) {
    connWarn = `Node ${nid} (${nodeName}) blocked by engine rule: ${String(clickRes.blocked)}.`;
  } else if (clickRes.needsConfirm) {
    connWarn = `Node ${nid} (${nodeName}) requires confirmation (${String(clickRes.needsConfirm)}) and was not allocated.`;
  } else if (clickRes.needsAttribute) {
    connWarn = `Node ${nid} (${nodeName}) is a +5 Attribute node; specify attributeNode + attribute (str|dex|int).`;
  } else if (!changed) {
    connWarn = isWeaponSetSwitch
      ? `Node ${nid} (${nodeName}) could not be reassigned from allocMode=${existingNodeMode} to allocMode=${targetAllocMode} (POE2-NO-OP).`
      : `Node ${nid} (${nodeName}) is unreachable/disconnected and was not allocated.`;
  }
  if (restoreWarn !== undefined) {
    connWarn = connWarn !== undefined ? `${connWarn} ${restoreWarn}` : restoreWarn;
  }

  return {
    changed,
    noOpReason: changed ? undefined : (connWarn ?? `tree_click(${nid}) made no allocation changes`),
    op: {
      op: "tree_click",
      applied: changed,
      noOp: !changed,
      detail: `node ${nid} (${nodeName}), delta=${nodesDelta}`,
      ...(connWarn !== undefined ? { connectivityWarning: connWarn } : {}),
      ...(degradedWarning !== undefined ? { degradedWarning } : {}),
    },
  };
}

export async function applyTreeNodeBatchOp(
  worker: SnapshotWorker,
  nodeIds: readonly number[],
  mode: "add" | "remove",
  targetAllocModeSpec: number | undefined,
): Promise<InternalOpOutcome> {
  const pre = await readTreeSnapshotState(worker);
  const beforeAlloc = pre.allocatedNodes;
  const targetAllocMode = targetAllocModeSpec ?? pre.allocMode ?? 0;

  const eligible = nodeIds.filter((id) => {
    const isAlloc = beforeAlloc.has(id);
    if (mode === "add") {
      if (!isAlloc) return true;
      const curNodeMode = readInteger(pre.nodeModes, String(id), 0);
      return (
        targetAllocModeSpec !== undefined && curNodeMode > 0 && curNodeMode !== targetAllocMode
      );
    }
    return isAlloc;
  });

  if (eligible.length === 0) {
    const reason =
      mode === "add"
        ? `All requested addNodes [${nodeIds.join(", ")}] are already allocated (allocMode=${targetAllocMode}; POE2-NO-OP).`
        : `None of the requested removeNodes [${nodeIds.join(", ")}] are currently allocated (POE2-NO-OP).`;
    return {
      changed: false,
      noOpReason: reason,
      op: {
        op: mode === "add" ? "tree_add_nodes" : "tree_remove_nodes",
        applied: false,
        noOp: true,
        detail: `${mode} [${nodeIds.join(",")}] (0 effective nodes)`,
      },
    };
  }

  let currentAlloc = new Set(beforeAlloc);
  const switchedWsIds: number[] = [];
  for (const id of eligible) {
    if (mode === "add" && currentAlloc.has(id) && targetAllocModeSpec === undefined) continue;
    if (mode === "remove" && !currentAlloc.has(id)) continue;
    const switchingWs =
      mode === "add" &&
      currentAlloc.has(id) &&
      targetAllocModeSpec !== undefined &&
      readInteger(pre.nodeModes, String(id), 0) > 0;
    if (switchingWs) {
      switchedWsIds.push(id);
    }
    let clickRes = await worker.call("tree_click", { id });
    if (switchingWs && !clickRes.blocked && !clickRes.needsConfirm && !clickRes.needsAttribute) {
      const mid = await readTreeSnapshotState(worker);
      if (!mid.allocatedNodes.has(id)) {
        clickRes = await worker.call("tree_click", { id });
      }
    }
    const tsNow = Array.isArray(clickRes.allocatedNodes)
      ? clickRes
      : await worker.call("get_tree_state", {});
    currentAlloc = new Set(readNumberArray(tsNow, "allocatedNodes").map((n) => Math.trunc(n)));
  }

  const post = await readTreeSnapshotState(worker);
  const nodesDelta = post.allocatedNodes.size - beforeAlloc.size;
  const effectiveChanged = hasTreeAllocationOrModeChanged(
    beforeAlloc,
    pre.nodeModes,
    post.allocatedNodes,
    post.nodeModes,
  );
  const failedSwitches = switchedWsIds.filter(
    (id) =>
      !post.allocatedNodes.has(id) ||
      readInteger(post.nodeModes, String(id), 0) !== targetAllocMode,
  );
  const switchValid = failedSwitches.length === 0;
  const changed = effectiveChanged && switchValid;
  let restoreWarn: string | undefined;
  if (!switchValid) {
    const toRestore = failedSwitches
      .filter((id) => !post.allocatedNodes.has(id))
      .map((id) => ({ id, prevMode: readInteger(pre.nodeModes, String(id), 0) }));
    if (toRestore.length > 0) {
      const unrestored = await restoreFailedWeaponSetNodes(worker, toRestore, pre, targetAllocMode);
      if (unrestored.length > 0) {
        restoreWarn = `Failed to restore WS node(s) [${unrestored.join(", ")}] after aborted switch.`;
      }
    }
  }
  return {
    changed,
    noOpReason: changed
      ? undefined
      : !switchValid
        ? `Tree ${mode} could not reassign WS node(s) [${failedSwitches.join(", ")}] to allocMode=${targetAllocMode} (POE2-NO-OP).`
        : `Tree ${mode} for [${nodeIds.join(", ")}] produced no allocation changes (POE2-NO-OP).`,
    op: {
      op: mode === "add" ? "tree_add_nodes" : "tree_remove_nodes",
      applied: changed,
      noOp: !changed,
      detail: `${mode} [${nodeIds.join(",")}], delta=${nodesDelta}`,
      ...(restoreWarn !== undefined ? { connectivityWarning: restoreWarn } : {}),
    },
  };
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

  const addRes = await worker.call("add_item", {
    raw: rawItem,
    ...(slot !== undefined ? { slotName: slot } : {}),
  });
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
  if (slot !== undefined) {
    const slots = readRecordArray(addRes, "slots");
    if (slots.length > 0 && slotEquippedId(slots, slot) !== itemId) {
      await worker.call("equip_item", { id: itemId, slotName: slot });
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
    },
  };
}

export async function applyEquipAndTreeOps(
  worker: SnapshotWorker,
  spec: WhatIfMutationSpec,
  applyFlag: boolean,
  outcomes: InternalOpOutcome[],
): Promise<void> {
  if (spec.weaponSwap !== undefined) {
    let curSwap: boolean | undefined;
    try {
      const ws = await worker.call("get_weapon_set_state", {});
      if (typeof ws.useSecondWeaponSet === "boolean") curSwap = ws.useSecondWeaponSet;
    } catch {
      curSwap = undefined;
    }
    if (curSwap !== undefined && curSwap === spec.weaponSwap) {
      outcomes.push({
        changed: false,
        noOpReason: `Weapon swap is already ${String(spec.weaponSwap)} (POE2-NO-OP).`,
        op: {
          op: "weapon_swap",
          applied: false,
          noOp: true,
          detail: `on=${String(spec.weaponSwap)} (already set)`,
        },
      });
    } else {
      const swapRes = await worker.call("set_weapon_swap", { on: spec.weaponSwap });
      const noOp = swapRes.noOp === true || swapRes.changed === false;
      outcomes.push({
        changed: !noOp,
        noOpReason: noOp ? "set_weapon_swap reported no-op (POE2-NO-OP)." : undefined,
        op: { op: "weapon_swap", applied: !noOp, noOp, detail: `on=${String(spec.weaponSwap)}` },
      });
    }
  }

  const hasTreeNodeOps =
    spec.treeNode !== undefined ||
    (spec.addNodes !== undefined && spec.addNodes.length > 0) ||
    (spec.removeNodes !== undefined && spec.removeNodes.length > 0);
  let pairedAllocModeOutcomeIdx: number | null = null;
  let prevAllocModeForRestore: number | undefined;

  if (spec.allocMode !== undefined) {
    let curMode: number | undefined;
    try {
      const ws = await worker.call("get_weapon_set_state", {});
      if (typeof ws.allocMode === "number" && Number.isFinite(ws.allocMode)) {
        curMode = Math.trunc(ws.allocMode);
      }
    } catch {
      curMode = undefined;
    }
    if (curMode !== undefined && curMode === spec.allocMode) {
      outcomes.push({
        changed: false,
        noOpReason: `Tree allocMode is already ${spec.allocMode} (POE2-NO-OP).`,
        op: {
          op: "alloc_mode",
          applied: false,
          noOp: true,
          detail: `mode=${spec.allocMode} (already set)`,
        },
      });
    } else {
      const modeRes = await worker.call("set_alloc_mode", { mode: spec.allocMode });
      const noOp = modeRes.noOp === true || modeRes.changed === false;
      if (hasTreeNodeOps && !noOp) {
        pairedAllocModeOutcomeIdx = outcomes.length;
        prevAllocModeForRestore = curMode;
      }
      outcomes.push({
        changed: !noOp,
        noOpReason: noOp ? "set_alloc_mode reported no-op (POE2-NO-OP)." : undefined,
        op: { op: "alloc_mode", applied: !noOp, noOp, detail: `mode=${spec.allocMode}` },
      });
    }
  }

  const nodeOutcomes: InternalOpOutcome[] = [];
  if (spec.treeNode !== undefined) {
    nodeOutcomes.push(await applyTreeNodeOp(worker, spec, applyFlag));
  }
  if (spec.addNodes !== undefined && spec.addNodes.length > 0) {
    nodeOutcomes.push(await applyTreeNodeBatchOp(worker, spec.addNodes, "add", spec.allocMode));
  }
  if (spec.removeNodes !== undefined && spec.removeNodes.length > 0) {
    nodeOutcomes.push(
      await applyTreeNodeBatchOp(worker, spec.removeNodes, "remove", spec.allocMode),
    );
  }
  outcomes.push(...nodeOutcomes);

  // When `--alloc-mode` is paired with tree node ops, setting the brush mode alone MUST NOT
  // mask a no-op tree node mutation, and we restore `spec.allocMode` so compound `--apply`
  // calls never leave a mutated brush mode behind.
  if (
    pairedAllocModeOutcomeIdx !== null &&
    !nodeOutcomes.some((o) => o.changed && o.op.noOp !== true)
  ) {
    if (prevAllocModeForRestore !== undefined) {
      try {
        await worker.call("set_alloc_mode", { mode: prevAllocModeForRestore });
      } catch {
        // Ignore restore failure when downstream CoW rollback handles standalone no-op.
      }
    }
    const prev = outcomes[pairedAllocModeOutcomeIdx];
    if (prev !== undefined) {
      outcomes[pairedAllocModeOutcomeIdx] = {
        changed: false,
        noOpReason: undefined,
        op: { ...prev.op, applied: false, noOp: true },
      };
    }
  }

  if (spec.attributeNode !== undefined) {
    const attrIdx = ownValue(
      ATTR_MAP,
      String(spec.attribute ?? "")
        .trim()
        .toLowerCase(),
    );
    if (attrIdx === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid attribute ${JSON.stringify(spec.attribute)}; expected str/dex/int or 1/2/3.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const pre = await readTreeSnapshotState(worker);
    if (
      pre.allocatedNodes.has(spec.attributeNode) &&
      doesAttributeOverrideMatch(spec.attributeNode, attrIdx, pre.overrides, pre.hashOverrides)
    ) {
      outcomes.push({
        changed: false,
        noOpReason: `Attribute node ${spec.attributeNode} is already set to attribute=${attrIdx} (POE2-NO-OP).`,
        op: {
          op: "tree_attribute",
          applied: false,
          noOp: true,
          detail: `node=${spec.attributeNode} already attribute=${attrIdx}`,
        },
      });
    } else {
      const attrRes = await worker.call("tree_attribute", {
        id: spec.attributeNode,
        attribute: attrIdx,
      });
      const noOp = attrRes.noOp === true || attrRes.changed === false;
      outcomes.push({
        changed: !noOp,
        noOpReason: noOp ? "tree_attribute reported no-op (POE2-NO-OP)." : undefined,
        op: {
          op: "tree_attribute",
          applied: !noOp,
          noOp,
          detail: `node=${spec.attributeNode} attribute=${attrIdx}`,
        },
      });
    }
  }

  if (spec.itemText !== undefined && spec.itemText.trim().length > 0) {
    outcomes.push(await applyEquipItemOp(worker, spec.itemText, spec.slot));
  } else if (spec.unequipSlot !== undefined) {
    const prev = await fetchEquippedSlotRaw(worker, spec.unequipSlot);
    if (prev.selId === 0) {
      outcomes.push({
        changed: false,
        noOpReason: `Slot '${spec.unequipSlot}' is already empty (POE2-NO-OP).`,
        op: {
          op: "unequip_slot",
          applied: false,
          noOp: true,
          detail: `slot '${spec.unequipSlot}' already empty`,
        },
      });
    } else {
      const unRes = await worker.call("unequip_slot", { slotName: spec.unequipSlot });
      const noOp = unRes.noOp === true || unRes.changed === false;
      outcomes.push({
        changed: !noOp,
        noOpReason: noOp ? "unequip_slot reported no-op (POE2-NO-OP)." : undefined,
        op: { op: "unequip_slot", applied: !noOp, noOp, detail: `slot=${spec.unequipSlot}` },
      });
    }
  }
}
