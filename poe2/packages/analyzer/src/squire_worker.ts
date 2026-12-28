// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr, shareCodeToXml } from "@pob4agents/core";
import {
  hasSquireBuildSignal,
  hasSquireSignalInPayloads,
  SQUIRE_ANTI_PRUNING_ADVISORY,
} from "@pob4agents/game-data";
import type { DiagnoseFinding, SquireEquipmentSlotName, SquireSummary } from "@pob4agents/schema";
import {
  buildSquireAuditFindings,
  inspectSquireSummary,
  itemsPayloadHasSquireSet,
} from "./squire.js";
import {
  type AnalyzerWorker,
  readInteger,
  readNumberArray,
  readRecordArray,
} from "./worker_adapter.js";

export async function inspectSquireWithLivePayloads(
  worker: Pick<AnalyzerWorker, "call">,
  ctx: {
    readonly buildInfo?: Readonly<Record<string, unknown>> | undefined;
    readonly itemsPayload?: Readonly<Record<string, unknown>> | undefined;
    readonly skillsPayload?: Readonly<Record<string, unknown>> | undefined;
    readonly treePayload?: Readonly<Record<string, unknown>> | undefined;
    readonly notesText?: string | undefined;
    readonly savedXml?: string | undefined;
    readonly slotFilter?: SquireEquipmentSlotName | undefined;
    readonly includeRaw?: boolean | undefined;
  } = {},
): Promise<SquireSummary | undefined> {
  const itemsPayload =
    ctx.itemsPayload ?? (await worker.call("list_items", {}).catch(() => undefined));
  const skillsPayload =
    ctx.skillsPayload ?? (await worker.call("list_skills", {}).catch(() => undefined));
  const treePayload =
    ctx.treePayload ?? (await worker.call("get_tree_state", {}).catch(() => undefined));
  let notesText = ctx.notesText;
  if (notesText === undefined) {
    const notesRes = await worker.call("get_notes", {}).catch(() => undefined);
    notesText = notesRes !== undefined ? readStringOr(notesRes, "text") : undefined;
  }
  return inspectSquireSummaryForWorker(worker, {
    buildInfo: ctx.buildInfo,
    itemsPayload,
    skillsPayload,
    treePayload,
    notesText,
    savedXml: ctx.savedXml,
    slotFilter: ctx.slotFilter,
    includeRaw: ctx.includeRaw,
  });
}

/**
 * Worker-backed Squire inspection that fetches `item_raw` for equipped Squire slots (up to 6
 * items, zero extra RPCs on non-Squire builds) so static offhand/weapon/attribute checks have
 * real raw text while keeping `slot.raw` omitted from output unless `includeRaw === true`.
 */
export async function inspectSquireSummaryForWorker(
  worker: Pick<AnalyzerWorker, "call">,
  input: {
    readonly buildInfo?: Readonly<Record<string, unknown>> | undefined;
    readonly treePayload?: Readonly<Record<string, unknown>> | undefined;
    readonly itemsPayload?: Readonly<Record<string, unknown>> | undefined;
    readonly skillsPayload?: Readonly<Record<string, unknown>> | undefined;
    readonly notesText?: string | undefined;
    readonly savedXml?: string | undefined;
    readonly slotFilter?: SquireEquipmentSlotName | undefined;
    readonly includeRaw?: boolean | undefined;
  },
): Promise<SquireSummary | undefined> {
  const preliminary = inspectSquireSummary(input);
  if (preliminary === undefined) {
    return undefined;
  }

  let savedXml = input.savedXml;
  const hasNativeSquireItemSets =
    input.itemsPayload !== undefined &&
    readRecordArray(input.itemsPayload, "squireItemSets").length > 0;
  if (
    (preliminary.equipmentStatus === "unavailable_from_source" ||
      (preliminary.equipmentStatus === "empty_in_source" && !hasNativeSquireItemSets)) &&
    savedXml === undefined &&
    input.itemsPayload !== undefined &&
    itemsPayloadHasSquireSet(input.itemsPayload)
  ) {
    try {
      const xmlRes = await worker.call("save_xml", {});
      savedXml = readStringOr(xmlRes, "xml") || undefined;
    } catch {
      savedXml = undefined;
    }
  }

  const withXml =
    savedXml !== input.savedXml ? inspectSquireSummary({ ...input, savedXml }) : preliminary;
  if (withXml === undefined) {
    return undefined;
  }

  const fullForWeaponCheck =
    input.slotFilter !== undefined
      ? (inspectSquireSummary({ ...input, savedXml, slotFilter: undefined }) ?? withXml)
      : withXml;

  const rawByItemId = new Map<number, string>();
  const rawPresentInPayload = new Set<number>();
  if (input.itemsPayload !== undefined) {
    for (const item of readRecordArray(input.itemsPayload, "items")) {
      const id = readInteger(item, "id", 0);
      if (id > 0 && readStringOr(item, "raw").length > 0) {
        rawPresentInPayload.add(id);
      }
    }
  }
  const idsToFetch = new Set<number>();
  for (const sl of fullForWeaponCheck.slots) {
    if (sl.raw === undefined && !rawPresentInPayload.has(sl.itemId)) {
      idsToFetch.add(sl.itemId);
    }
  }
  if (idsToFetch.size === 0) {
    return withXml;
  }
  for (const iid of idsToFetch) {
    try {
      const rawRes = await worker.call("item_raw", { id: iid });
      const rawText = readStringOr(rawRes, "raw");
      if (rawText.length > 0) {
        rawByItemId.set(iid, rawText);
      }
    } catch {
      // Optional raw fetch unavailable on minimal mock workers.
    }
  }
  if (rawByItemId.size === 0) {
    return withXml;
  }
  return inspectSquireSummary({ ...input, savedXml, rawByItemId });
}

export async function runAndAppendSquireAudit(
  worker: AnalyzerWorker,
  findings: DiagnoseFinding[],
  ctx: {
    readonly itemsPayload: Readonly<Record<string, unknown>>;
    readonly skillsPayload: Readonly<Record<string, unknown>>;
    readonly treePayload: Readonly<Record<string, unknown>>;
    readonly notesText: string;
  },
): Promise<SquireSummary | undefined> {
  const squire = await inspectSquireSummaryForWorker(worker, ctx);
  if (squire !== undefined) {
    findings.push(...buildSquireAuditFindings(squire));
  }
  return squire;
}

export async function buildSquireEquippedItemsPayload(
  worker: AnalyzerWorker,
  res: Readonly<Record<string, unknown>>,
  info: Readonly<Record<string, unknown>>,
  squireSlot: SquireEquipmentSlotName | undefined,
  includeRaw: boolean | undefined,
): Promise<{
  readonly slots: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly items: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly rawText: string | null;
  readonly squire: SquireSummary | undefined;
}> {
  const squire = await inspectSquireWithLivePayloads(worker, {
    buildInfo: info,
    itemsPayload: res,
    slotFilter: squireSlot,
    includeRaw,
  });
  const allItems = readRecordArray(res, "items");
  const itemMap = new Map<number, Readonly<Record<string, unknown>>>();
  for (const it of allItems) {
    const id = readInteger(it, "id", 0);
    if (id > 0) {
      itemMap.set(id, it);
    }
  }
  const slots = (squire?.slots ?? []).map((entry) => ({
    name: entry.slot,
    selItemId: entry.itemId,
  }));
  const items = (squire?.slots ?? []).map((entry) => {
    const baseRec = itemMap.get(entry.itemId) ?? { id: entry.itemId, name: entry.name };
    return entry.raw !== undefined ? { ...baseRec, raw: entry.raw } : baseRec;
  });
  const rawText =
    squireSlot !== undefined && includeRaw === true ? (squire?.slots[0]?.raw ?? null) : null;
  return { slots, items, rawText, squire };
}

/**
 * Probe live worker RPC payloads (never `lastGoodCode`) for Knight `Esteemed Mentor` /
 * `Summon Squire` / `[Squire]` ItemSet signals with full parity to `hasSquireBuildSignal`.
 */
export async function probeLiveWorkerSquireState(
  worker: Pick<AnalyzerWorker, "call">,
): Promise<boolean> {
  const [treePayload, skillsPayload, itemsPayload] = await Promise.all([
    worker.call("get_tree_state", {}).catch(() => undefined),
    worker.call("list_skills", {}).catch(() => undefined),
    worker.call("list_items", {}).catch(() => undefined),
  ]);
  return hasSquireSignalInPayloads({
    allocatedNodes:
      treePayload !== undefined ? readNumberArray(treePayload, "allocatedNodes") : undefined,
    skillGroups: skillsPayload !== undefined ? readRecordArray(skillsPayload, "groups") : undefined,
    itemSets: itemsPayload !== undefined ? readRecordArray(itemsPayload, "itemSets") : undefined,
    squireItemSets:
      itemsPayload !== undefined ? readRecordArray(itemsPayload, "squireItemSets") : undefined,
  });
}

/**
 * Lightweight Squire detector for `what-if`: checks in-memory `lastGoodCode` XML with zero RPCs
 * when available, and falls back to live payload probing (including `ascendClassName === "None"`
 * or non-Knight builds carrying Summon Squire / `[Squire]` ItemSet) when `lastGoodCode` is absent.
 */
export async function detectWorkerSquireState(worker: AnalyzerWorker): Promise<boolean> {
  const code = worker.lastGoodCode;
  if (typeof code === "string" && code.trim().length > 0) {
    try {
      const xml = shareCodeToXml(code);
      return hasSquireBuildSignal(xml);
    } catch {
      // Fall through to live payload probe when lastGoodCode cannot be decoded.
    }
  }
  return probeLiveWorkerSquireState(worker);
}

export function formatSquireGuardrailWarningIfActive(active: boolean): string | undefined {
  return active ? SQUIRE_ANTI_PRUNING_ADVISORY : undefined;
}
