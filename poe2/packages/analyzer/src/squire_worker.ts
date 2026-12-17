// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import type { DiagnoseFinding, SquireEquipmentSlotName, SquireSummary } from "@pob4agents/schema";
import {
  buildSquireAuditFindings,
  inspectSquireSummary,
  itemsPayloadHasSquireSet,
} from "./squire.js";
import { type AnalyzerWorker, readInteger, readRecordArray } from "./worker_adapter.js";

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
 * Worker-backed Squire inspection that fetches `item_raw` only when needed (Squire `Weapon 2`
 * off-hand check, two-handed `Weapon 1` parry check when `Weapon 2` is empty, or `--include-raw`),
 * with zero extra RPCs on non-Squire builds.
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
  const idsToFetch = new Set<number>();
  if (input.includeRaw === true) {
    for (const sl of withXml.slots) {
      if (sl.raw === undefined) {
        idsToFetch.add(sl.itemId);
      }
    }
  }
  const offhand = fullForWeaponCheck.slots.find((s) => s.slot === "Weapon 2");
  if (offhand !== undefined) {
    if (offhand.raw === undefined && offhand.defensiveOffhandKind === undefined) {
      idsToFetch.add(offhand.itemId);
    }
  } else {
    // When Weapon 2 is empty, check Weapon 1 raw text for 2H Sword `Grants Skill: Parry`.
    const mainhand = fullForWeaponCheck.slots.find((s) => s.slot === "Weapon 1");
    if (
      mainhand !== undefined &&
      mainhand.raw === undefined &&
      mainhand.defensiveOffhandKind === undefined
    ) {
      idsToFetch.add(mainhand.itemId);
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
