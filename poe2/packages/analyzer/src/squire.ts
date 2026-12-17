// SPDX-License-Identifier: GPL-3.0-only
import {
  classifySquireDefensiveOffhandItem,
  detectSquireDefensiveOffhandRisk,
  isRecord,
  isSquireEquipmentSlotName,
  isSquireItemSetTitle,
  isSquireSkillGemIdentity,
  parseSquireSignalsFromXml,
  readBooleanOr,
  readOptionalString,
  readStringOr,
  SQUIRE_ASCENDANCY_NODE_ID,
  SQUIRE_EQUIPMENT_SLOTS,
  selectSquireItemSetForActiveSet,
} from "@pob4agents/core";
import type {
  DiagnoseFinding,
  SquireEquipmentSlotEntry,
  SquireEquipmentSlotName,
  SquireEquipmentStatus,
  SquireSkillGemSummary,
  SquireSkillGroupSummary,
  SquireSummary,
} from "@pob4agents/schema";
import {
  type AnalyzerWorker,
  readInteger,
  readNumberArray,
  readRecordArray,
} from "./worker_adapter.js";

interface SquireItemSetBinding {
  readonly id: number | string;
  readonly title: string;
  readonly slots: ReadonlyArray<{
    readonly name: SquireEquipmentSlotName;
    readonly itemId: number;
  }>;
}

export interface InspectSquireInput {
  readonly buildInfo?: Readonly<Record<string, unknown>> | undefined;
  readonly treePayload?: Readonly<Record<string, unknown>> | undefined;
  readonly itemsPayload?: Readonly<Record<string, unknown>> | undefined;
  readonly skillsPayload?: Readonly<Record<string, unknown>> | undefined;
  readonly notesText?: string | undefined;
  readonly savedXml?: string | undefined;
  readonly slotFilter?: SquireEquipmentSlotName | undefined;
  readonly rawByItemId?: ReadonlyMap<number, string> | undefined;
  readonly includeRaw?: boolean | undefined;
}

function parseSetId(raw: unknown): number | string | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.trunc(raw);
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  return null;
}

function readSquireItemSetsFromItemsPayload(itemsPayload: Readonly<Record<string, unknown>>): {
  readonly activeItemSetId: number | string | null;
  readonly allSets: readonly { readonly id: number | string; readonly title: string }[];
  readonly squireBindings: readonly SquireItemSetBinding[];
} {
  const activeItemSetId = parseSetId(itemsPayload.activeItemSetId);
  const allSets: Array<{ readonly id: number | string; readonly title: string }> = [];
  for (const s of readRecordArray(itemsPayload, "itemSets")) {
    const id = parseSetId(s.id);
    if (id !== null) {
      allSets.push({ id, title: readStringOr(s, "title") });
    }
  }

  const rawSquireSets = readRecordArray(itemsPayload, "squireItemSets");
  if (rawSquireSets.length > 0) {
    const squireBindings: SquireItemSetBinding[] = [];
    for (const s of rawSquireSets) {
      const id = parseSetId(s.id);
      const title = readStringOr(s, "title").trim();
      if (id === null || !isSquireItemSetTitle(title)) {
        continue;
      }
      const slots: Array<{ readonly name: SquireEquipmentSlotName; readonly itemId: number }> = [];
      for (const sl of readRecordArray(s, "slots")) {
        const name = readStringOr(sl, "name").trim();
        const itemId =
          readInteger(sl, "selItemId", 0) ||
          readInteger(sl, "itemId", 0) ||
          readInteger(sl, "selectedId", 0);
        if (isSquireEquipmentSlotName(name) && itemId > 0) {
          slots.push({ name, itemId });
        }
      }
      squireBindings.push({ id, title, slots });
    }
    return { activeItemSetId, allSets, squireBindings };
  }

  // Fallback for engines/mocks without `agent_probes.lua` `squireItemSets`: reconstruct via `usedIn`.
  const bySetKey = new Map<
    string,
    {
      readonly id: number | string;
      readonly title: string;
      readonly slots: Array<{ readonly name: SquireEquipmentSlotName; readonly itemId: number }>;
    }
  >();
  for (const s of allSets) {
    if (isSquireItemSetTitle(s.title)) {
      bySetKey.set(String(s.id), { id: s.id, title: s.title, slots: [] });
    }
  }
  for (const item of readRecordArray(itemsPayload, "items")) {
    const itemId = readInteger(item, "id", 0);
    const usedIn = isRecord(item.usedIn) ? item.usedIn : null;
    if (itemId <= 0 || usedIn === null) {
      continue;
    }
    const setId = parseSetId(usedIn.setId);
    const setTitle = readStringOr(usedIn, "setTitle").trim();
    const slotName = readStringOr(usedIn, "slot").trim();
    if (setId === null || !isSquireItemSetTitle(setTitle) || !isSquireEquipmentSlotName(slotName)) {
      continue;
    }
    const key = String(setId);
    let bucket = bySetKey.get(key);
    if (bucket === undefined) {
      bucket = { id: setId, title: setTitle, slots: [] };
      bySetKey.set(key, bucket);
    }
    if (!bucket.slots.some((e) => e.name === slotName)) {
      bucket.slots.push({ name: slotName, itemId });
    }
  }
  return { activeItemSetId, allSets, squireBindings: [...bySetKey.values()] };
}

function toSkillGemSummary(gem: Readonly<Record<string, unknown>>): SquireSkillGemSummary {
  const name =
    readOptionalString(gem, "nameSpec")?.trim() ||
    readOptionalString(gem, "name")?.trim() ||
    readOptionalString(gem, "skillId")?.trim() ||
    "Unknown";
  const nameZh = readOptionalString(gem, "nameZh")?.trim();
  const skillId = readOptionalString(gem, "skillId")?.trim();
  const gemId = readOptionalString(gem, "gemId")?.trim();
  return {
    name,
    ...(nameZh !== undefined && nameZh.length > 0 ? { nameZh } : {}),
    ...(skillId !== undefined && skillId.length > 0 ? { skillId } : {}),
    ...(gemId !== undefined && gemId.length > 0 ? { gemId } : {}),
    level: Math.max(0, readInteger(gem, "level", 1)),
    quality: Math.max(0, readInteger(gem, "quality", 0)),
    isSupport: readBooleanOr(gem, "isSupport", readBooleanOr(gem, "support", false)),
    enabled: readBooleanOr(gem, "enabled", true),
  };
}

function extractSquireSkillGroups(
  skillsPayload: Readonly<Record<string, unknown>> | undefined,
): readonly SquireSkillGroupSummary[] {
  if (skillsPayload === undefined) {
    return [];
  }
  const rawGroups = readRecordArray(skillsPayload, "groups");
  const parsed: Array<{
    readonly group: SquireSkillGroupSummary;
    readonly isTreeAnchor: boolean;
  }> = [];

  for (let i = 0; i < rawGroups.length; i += 1) {
    const grp = rawGroups[i];
    if (grp === undefined) {
      continue;
    }
    const rawGems = readRecordArray(grp, "gems");
    const gems = rawGems.length > 0 ? rawGems : readRecordArray(grp, "gemList");
    const squireRaw = gems.find((g) =>
      isSquireSkillGemIdentity({
        skillId: readOptionalString(g, "skillId"),
        gemId: readOptionalString(g, "gemId"),
        nameSpec: readOptionalString(g, "nameSpec"),
        name: readOptionalString(g, "name"),
      }),
    );
    if (squireRaw === undefined) {
      continue;
    }
    const squireGem = toSkillGemSummary(squireRaw);
    const activeSkills: SquireSkillGemSummary[] = [];
    const supports: SquireSkillGemSummary[] = [];
    for (const g of gems) {
      if (g === squireRaw) {
        continue;
      }
      const summary = toSkillGemSummary(g);
      if (summary.isSupport) {
        supports.push(summary);
      } else {
        activeSkills.push(summary);
      }
    }
    const groupIndex = readInteger(grp, "index", i + 1);
    const enabled = readBooleanOr(grp, "enabled", true);
    const label = readOptionalString(grp, "label")?.trim();
    const source = readOptionalString(grp, "source")?.trim() ?? "";
    const isBare = activeSkills.length === 0 && supports.length === 0;
    const isTreeAnchor =
      isBare && (!enabled || source.startsWith(`Tree:${SQUIRE_ASCENDANCY_NODE_ID}`));
    parsed.push({
      isTreeAnchor,
      group: {
        groupIndex,
        enabled,
        ...(label !== undefined && label.length > 0 ? { label } : {}),
        squireGem,
        activeSkills,
        supports,
      },
    });
  }

  const hasDetailedOrEnabled = parsed.some((p) => !p.isTreeAnchor);
  return parsed.filter((p) => !hasDetailedOrEnabled || !p.isTreeAnchor).map((p) => p.group);
}

function inferUnavailableEquipmentHint(notesText: string | undefined): string {
  const low = (notesText ?? "").toLowerCase();
  if (low.includes("wegame")) {
    return "CN WeGame API does not export Knight Squire's 6-slot equipment (only the Summon Squire skill group is exported).";
  }
  if (low.includes("d2core")) {
    return "This d2core build variant did not include squireGear 6-slot equipment.";
  }
  if (low.includes("poe.ninja")) {
    return "poe.ninja PoB2 export does not include Knight Squire's 6-slot equipment.";
  }
  return "No [Squire] ItemSet was found in this build; the import source may not export Knight Squire's 6-slot equipment (d2core builds with squireGear or PoB2 XML with a [Squire] ItemSet populate all 6 slots).";
}

function selectBinding(
  itemsPayload: Readonly<Record<string, unknown>> | undefined,
  savedXml: string | undefined,
): SquireItemSetBinding | null {
  if (itemsPayload !== undefined) {
    const parsed = readSquireItemSetsFromItemsPayload(itemsPayload);
    if (parsed.squireBindings.length > 0) {
      const lookupSets = [
        ...parsed.allSets.filter((s) => !isSquireItemSetTitle(s.title)),
        ...parsed.squireBindings.map((b) => ({ id: b.id, title: b.title })),
      ];
      const chosen = selectSquireItemSetForActiveSet(lookupSets, parsed.activeItemSetId);
      if (chosen !== null) {
        const hit = parsed.squireBindings.find((b) => String(b.id) === String(chosen.id));
        if (hit !== undefined) {
          return hit;
        }
      }
      return parsed.squireBindings[0] ?? null;
    }
  }
  if (savedXml !== undefined && savedXml.length > 0) {
    const xmlSig = parseSquireSignalsFromXml(savedXml);
    if (xmlSig.hasSquireItemSet) {
      const chosen = selectSquireItemSetForActiveSet(xmlSig.itemSets, xmlSig.activeItemSetId);
      if (chosen !== null) {
        return { id: chosen.id, title: chosen.title, slots: chosen.slots };
      }
    }
  }
  return null;
}

/**
 * Pure inspection of Knight `Summon Squire` state from bridge/XML payloads.
 * Returns `undefined` for all non-Squire builds to enforce strict 0-drift parity.
 */
export function inspectSquireSummary(input: InspectSquireInput): SquireSummary | undefined {
  const xmlSignals =
    input.savedXml !== undefined && input.savedXml.length > 0
      ? parseSquireSignalsFromXml(input.savedXml)
      : undefined;
  const allocatedNodes =
    input.treePayload !== undefined ? readNumberArray(input.treePayload, "allocatedNodes") : [];
  const sourceNodeAllocated =
    allocatedNodes.length > 0
      ? allocatedNodes.includes(SQUIRE_ASCENDANCY_NODE_ID)
      : xmlSignals?.hasAscendancyNode;
  const skillGroups = extractSquireSkillGroups(input.skillsPayload);
  const binding = selectBinding(input.itemsPayload, input.savedXml);

  if (
    sourceNodeAllocated !== true &&
    skillGroups.length === 0 &&
    binding === null &&
    xmlSignals?.hasSquireSkill !== true
  ) {
    return undefined;
  }

  const itemById = new Map<number, Readonly<Record<string, unknown>>>();
  if (input.itemsPayload !== undefined) {
    for (const item of readRecordArray(input.itemsPayload, "items")) {
      const id = readInteger(item, "id", 0);
      if (id > 0) {
        itemById.set(id, item);
      }
    }
  }

  const slotItemIdMap = new Map<SquireEquipmentSlotName, number>();
  if (binding !== null) {
    for (const sl of binding.slots) {
      if (!slotItemIdMap.has(sl.name)) {
        slotItemIdMap.set(sl.name, sl.itemId);
      }
    }
  }

  const allSlots: SquireEquipmentSlotEntry[] = [];
  const missingSlots: SquireEquipmentSlotName[] = [];
  for (const slot of SQUIRE_EQUIPMENT_SLOTS) {
    const itemId = slotItemIdMap.get(slot);
    if (itemId === undefined) {
      missingSlots.push(slot);
      continue;
    }
    const item = itemById.get(itemId);
    const name =
      (item !== undefined ? readOptionalString(item, "name")?.trim() : undefined) ||
      (item !== undefined ? readOptionalString(item, "title")?.trim() : undefined) ||
      (item !== undefined ? readOptionalString(item, "baseName")?.trim() : undefined) ||
      `Item #${itemId}`;
    const nameZh = item !== undefined ? readOptionalString(item, "nameZh")?.trim() : undefined;
    const baseName = item !== undefined ? readOptionalString(item, "baseName")?.trim() : undefined;
    const baseNameZh =
      item !== undefined ? readOptionalString(item, "baseNameZh")?.trim() : undefined;
    const rarity = item !== undefined ? readOptionalString(item, "rarity")?.trim() : undefined;
    const itemType = item !== undefined ? readOptionalString(item, "type")?.trim() : undefined;
    const rawText =
      (item !== undefined ? readOptionalString(item, "raw") : undefined) ??
      input.rawByItemId?.get(itemId);
    const defensiveOffhandKind = classifySquireDefensiveOffhandItem({
      slot,
      itemType,
      baseName,
      raw: rawText,
    });
    allSlots.push({
      slot,
      itemId,
      name,
      ...(nameZh !== undefined && nameZh.length > 0 ? { nameZh } : {}),
      ...(baseName !== undefined && baseName.length > 0 ? { baseName } : {}),
      ...(baseNameZh !== undefined && baseNameZh.length > 0 ? { baseNameZh } : {}),
      ...(rarity !== undefined && rarity.length > 0 ? { rarity } : {}),
      ...(itemType !== undefined && itemType.length > 0 ? { itemType } : {}),
      ...(input.includeRaw === true && rawText !== undefined && rawText.length > 0
        ? { raw: rawText }
        : {}),
      ...(defensiveOffhandKind !== undefined ? { defensiveOffhandKind } : {}),
    });
  }

  const defensiveOffhandRisk = detectSquireDefensiveOffhandRisk(
    allSlots.map((entry) => {
      const itemRec = itemById.get(entry.itemId);
      const fallbackRaw = itemRec !== undefined ? readOptionalString(itemRec, "raw") : undefined;
      return {
        slot: entry.slot,
        name: entry.name,
        itemType: entry.itemType,
        baseName: entry.baseName,
        raw: entry.raw ?? fallbackRaw ?? input.rawByItemId?.get(entry.itemId),
      };
    }),
  );

  let equipmentStatus: SquireEquipmentStatus;
  let equipmentSourceHint: string | undefined;
  if (binding === null) {
    equipmentStatus = "unavailable_from_source";
    equipmentSourceHint = inferUnavailableEquipmentHint(input.notesText);
  } else if (allSlots.length === 0) {
    equipmentStatus = "empty_in_source";
    equipmentSourceHint =
      "A [Squire] ItemSet exists in this build, but all 6 Squire equipment slots are empty.";
  } else {
    equipmentStatus = "equipped";
  }

  const visibleSlots =
    input.slotFilter !== undefined
      ? allSlots.filter((entry) => entry.slot === input.slotFilter)
      : allSlots;

  return {
    present: true,
    simulationPhase: "phase1_import_only",
    ...(sourceNodeAllocated !== undefined ? { sourceNodeAllocated } : {}),
    ...(binding !== null ? { itemSetId: binding.id, itemSetTitle: binding.title } : {}),
    equipmentStatus,
    ...(equipmentSourceHint !== undefined ? { equipmentSourceHint } : {}),
    equippedSlotCount: allSlots.length,
    missingSlots,
    slots: visibleSlots,
    skillGroups,
    ...(defensiveOffhandRisk !== undefined ? { defensiveOffhandRisk } : {}),
  };
}

export function buildSquireAuditFindings(squire: SquireSummary): readonly DiagnoseFinding[] {
  const out: DiagnoseFinding[] = [];
  if (squire.equipmentStatus === "unavailable_from_source") {
    out.push({
      severity: "advisory",
      category: "squire_equipment_unavailable",
      message: `${squire.equipmentSourceHint ?? "Knight Squire 6-slot equipment was not exported by this import source."} (Phase 1 restores Squire gear & skills without independent Squire DPS simulation.)`,
    });
  }
  if (squire.defensiveOffhandRisk !== undefined) {
    out.push({
      severity: "advisory",
      category: "squire_defensive_offhand_ai_loop",
      message: squire.defensiveOffhandRisk.reason,
    });
  }
  return out;
}

export function itemsPayloadHasSquireSet(itemsPayload: Readonly<Record<string, unknown>>): boolean {
  if (readRecordArray(itemsPayload, "squireItemSets").length > 0) {
    return true;
  }
  return readRecordArray(itemsPayload, "itemSets").some((s) =>
    isSquireItemSetTitle(readStringOr(s, "title")),
  );
}

export function skillGroupsContainSquire(
  groups: ReadonlyArray<Readonly<Record<string, unknown>>>,
): boolean {
  for (const grp of groups) {
    const rawGems = readRecordArray(grp, "gems");
    const gems = rawGems.length > 0 ? rawGems : readRecordArray(grp, "gemList");
    for (const g of gems) {
      if (
        isSquireSkillGemIdentity({
          skillId: readOptionalString(g, "skillId"),
          gemId: readOptionalString(g, "gemId"),
          nameSpec: readOptionalString(g, "nameSpec"),
          name: readOptionalString(g, "name"),
        })
      ) {
        return true;
      }
    }
  }
  return false;
}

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
 * defensive offhand detection or `--include-raw`), with zero extra RPCs on non-Squire builds.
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
  if (
    preliminary.equipmentStatus === "unavailable_from_source" &&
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

  const rawByItemId = new Map<number, string>();
  const idsToFetch = new Set<number>();
  if (input.includeRaw === true) {
    for (const sl of withXml.slots) {
      if (sl.raw === undefined) {
        idsToFetch.add(sl.itemId);
      }
    }
  }
  const offhand = withXml.slots.find((s) => s.slot === "Weapon 2");
  if (
    offhand !== undefined &&
    offhand.raw === undefined &&
    offhand.defensiveOffhandKind === undefined
  ) {
    idsToFetch.add(offhand.itemId);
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
