// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readStringOr } from "@pob4agents/core";
import { parseVariantOverridesFromTreeState } from "@pob4agents/game-data";
import type { SnapshotWorker } from "@pob4agents/lua-bridge";
import { readInteger, readNumberArray, readRecord, readRecordArray } from "../worker_adapter.js";

export { extractNormalizedCustomMods, normalizeMultilineText } from "../custom_mods.js";

const ATTR_NAMES: Readonly<Record<1 | 2 | 3, string>> = {
  1: "strength",
  2: "dexterity",
  3: "intelligence",
};

const STRIP_CANONICAL_LINE_RE = /^(?:unique\s+id|item\s+id)\s*:/i;
const STRIP_CLIPBOARD_HEADER_RE = /^(?:item\s+class|levelreq)\s*:/i;
const ZERO_IMPLICITS_RE = /^implicits\s*:\s*0$/i;
const ZERO_QUALITY_RE = /^quality\s*:\s*\+?0%?$/i;
const SEPARATOR_LINE_RE = /^-{4,}$/;
const RARITY_LINE_RE = /^rarity\s*:\s*(.+)$/i;

/**
 * Normalize two PoB2 `ItemClass:BuildRaw()` payloads for canonical item equality.
 * Strips per-instance metadata (`Unique ID`, `Item ID`), normalizes CRLF and blank lines.
 */
export function normalizeCanonicalBuildRaw(raw: string): string {
  const out: string[] = [];
  for (const rawLine of raw.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (STRIP_CANONICAL_LINE_RE.test(line)) continue;
    const rarityMatch = RARITY_LINE_RE.exec(line);
    if (rarityMatch?.[1] !== undefined) {
      out.push(`rarity: ${rarityMatch[1].trim().toLowerCase()}`);
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

/**
 * Normalize incoming clipboard/PoB item text against an already-equipped slot item text.
 * Strips `Unique ID`, `Item ID`, `Item Class`, `--------` separators, derived `LevelReq`,
 * and zero-valued `Implicits: 0` / `Quality: 0` defaults while preserving all item stats.
 */
export function normalizeItemTextForCompare(raw: string): string {
  const out: string[] = [];
  for (const rawLine of raw.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (SEPARATOR_LINE_RE.test(line)) continue;
    if (STRIP_CANONICAL_LINE_RE.test(line)) continue;
    if (STRIP_CLIPBOARD_HEADER_RE.test(line)) continue;
    if (ZERO_IMPLICITS_RE.test(line)) continue;
    if (ZERO_QUALITY_RE.test(line)) continue;
    const rarityMatch = RARITY_LINE_RE.exec(line);
    if (rarityMatch?.[1] !== undefined) {
      out.push(`rarity: ${rarityMatch[1].trim().toLowerCase()}`);
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

export function slotEquippedId(
  slots: ReadonlyArray<Readonly<Record<string, unknown>>>,
  slotName: string,
): number {
  const low = slotName.toLowerCase();
  for (const s of slots) {
    if (readStringOr(s, "name") === slotName) {
      return (
        readInteger(s, "selItemId", 0) ||
        readInteger(s, "selectedId", 0) ||
        readInteger(s, "itemId", 0)
      );
    }
  }
  for (const s of slots) {
    if (readStringOr(s, "name").toLowerCase() === low) {
      return (
        readInteger(s, "selItemId", 0) ||
        readInteger(s, "selectedId", 0) ||
        readInteger(s, "itemId", 0)
      );
    }
  }
  return 0;
}

export async function fetchEquippedSlotRaw(
  worker: SnapshotWorker,
  slotName: string,
  preFetchedListing?: Readonly<Record<string, unknown>>,
): Promise<{ readonly selId: number; readonly raw: string }> {
  let listing: Readonly<Record<string, unknown>>;
  if (preFetchedListing !== undefined) {
    listing = preFetchedListing;
  } else {
    try {
      listing = await worker.call("list_items", {});
    } catch {
      return { selId: 0, raw: "" };
    }
  }
  const slots = readRecordArray(listing, "slots");
  const items = readRecordArray(listing, "items");
  const selId = slotEquippedId(slots, slotName);
  if (selId <= 0) {
    return { selId: 0, raw: "" };
  }
  const itemObj = items.find((it) => readInteger(it, "id", 0) === selId);
  let raw = itemObj !== undefined ? readStringOr(itemObj, "raw") : "";
  if (raw.length === 0) {
    try {
      raw = readStringOr(await worker.call("item_raw", { id: selId }), "raw");
    } catch {
      raw = "";
    }
  }
  return { selId, raw };
}

export interface TreePreState {
  readonly allocatedNodes: ReadonlySet<number>;
  readonly overrides: Readonly<Record<string, unknown>>;
  readonly variantOverrides?: ReadonlyMap<number, number> | undefined;
  readonly allocMode: number | undefined;
  readonly nodeModes: Readonly<Record<string, unknown>>;
  readonly hashOverrides: Readonly<Record<string, unknown>>;
  readonly useSecondWeaponSet: boolean | undefined;
}

export async function readTreeSnapshotState(worker: SnapshotWorker): Promise<TreePreState> {
  const ts = await worker.call("get_tree_state", {});
  const allocatedNodes = new Set(readNumberArray(ts, "allocatedNodes").map((n) => Math.trunc(n)));
  const overrides = readRecord(ts, "overrides");
  const variantOverrides = parseVariantOverridesFromTreeState(ts);

  let allocMode: number | undefined;
  let nodeModes: Record<string, unknown> = {};
  let hashOverrides: Record<string, unknown> = {};
  let useSecondWeaponSet: boolean | undefined;
  try {
    const ws = await worker.call("get_weapon_set_state", {});
    if (typeof ws.allocMode === "number" && Number.isFinite(ws.allocMode)) {
      allocMode = Math.trunc(ws.allocMode);
    }
    nodeModes = readRecord(ws, "nodeModes");
    hashOverrides = readRecord(ws, "hashOverrides");
    if (typeof ws.useSecondWeaponSet === "boolean") {
      useSecondWeaponSet = ws.useSecondWeaponSet;
    }
  } catch {
    // Minimal mocks may omit get_weapon_set_state.
  }

  return {
    allocatedNodes,
    overrides,
    ...(variantOverrides !== undefined ? { variantOverrides } : {}),
    allocMode,
    nodeModes,
    hashOverrides,
    useSecondWeaponSet,
  };
}

export function doesAttributeOverrideMatch(
  nid: number,
  attrIdx: 1 | 2 | 3,
  overrides: Readonly<Record<string, unknown>>,
  hashOverrides: Readonly<Record<string, unknown>>,
): boolean {
  const targetAttr = ATTR_NAMES[attrIdx];
  const key = String(nid);
  const candidates = [overrides[key], hashOverrides[key]];
  for (const cand of candidates) {
    if (!isRecord(cand)) continue;
    const nameLow = readStringOr(cand, "name").trim().toLowerCase();
    if (nameLow === targetAttr || nameLow.includes(targetAttr)) {
      return true;
    }
    const statList = Array.isArray(cand.stats) ? cand.stats : Array.isArray(cand.sd) ? cand.sd : [];
    for (const s of statList) {
      if (typeof s === "string" && s.toLowerCase().includes(targetAttr)) {
        return true;
      }
    }
  }
  return false;
}

export function resolvePreAttributeOverrideIndex(
  nid: number,
  pre: TreePreState,
): 1 | 2 | 3 | undefined {
  for (const attrIdx of [1, 2, 3] as const) {
    if (doesAttributeOverrideMatch(nid, attrIdx, pre.overrides, pre.hashOverrides)) {
      return attrIdx;
    }
  }
  return undefined;
}

/**
 * Self-heal nodes that were deallocated during click #1 of a WS reassignment whose click #2
 * failed (e.g. `+5 Attribute` node returning `needsAttribute`), preventing silent node loss
 * inside compound `--apply` mutations. Returns any node IDs that still failed verification.
 */
export async function restoreFailedWeaponSetNodes(
  worker: SnapshotWorker,
  failedEntries: readonly { readonly id: number; readonly prevMode: number }[],
  pre: TreePreState,
  restoreAllocModeAfter: number | undefined,
): Promise<readonly number[]> {
  for (const { id, prevMode } of failedEntries) {
    try {
      await worker.call("set_alloc_mode", { mode: prevMode });
      const origAttr = resolvePreAttributeOverrideIndex(id, pre);
      if (origAttr !== undefined) {
        await worker.call("tree_attribute", { id, attribute: origAttr });
      } else {
        await worker.call("tree_click", { id });
      }
    } catch {
      // Fall through to post-restore verification below.
    }
  }
  if (restoreAllocModeAfter !== undefined) {
    try {
      await worker.call("set_alloc_mode", { mode: restoreAllocModeAfter });
    } catch {
      // Best-effort brush restore; caller handles paired allocMode rollback.
    }
  }
  const verified = await readTreeSnapshotState(worker);
  return failedEntries
    .filter(
      ({ id, prevMode }) =>
        !verified.allocatedNodes.has(id) ||
        readInteger(verified.nodeModes, String(id), 0) !== prevMode,
    )
    .map(({ id }) => id);
}

export function isConfigRpcNoOp(cfgRes: Readonly<Record<string, unknown>>): boolean {
  if (cfgRes.noOp === true || cfgRes.changed === false) {
    return true;
  }
  if (Object.hasOwn(cfgRes, "after")) {
    if (cfgRes.before === cfgRes.after) {
      return true;
    }
    if (
      cfgRes.type === "check" &&
      (cfgRes.before === undefined || cfgRes.before === null) &&
      cfgRes.after === false
    ) {
      return true;
    }
  }
  return false;
}
