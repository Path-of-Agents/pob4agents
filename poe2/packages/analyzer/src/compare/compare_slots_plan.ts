// SPDX-License-Identifier: GPL-3.0-only
import { decodeXmlEntities } from "@pob4agents/build-import";
import { readNumberOr } from "@pob4agents/core";
import {
  findFirstXmlTag,
  findXmlTagBlocks,
  parseXmlAttributes,
  type XmlTagBlock,
} from "../xml_utils.js";
import {
  type CompareSlotPlanOptions,
  classifyWeaponHandKind,
  getBaseHandKindMap,
  hasGrantsSkillInRaw,
  type ParsedItemRequirements,
  parseItemHeader,
  parseItemTextRequirements,
  stripXmlTagsLinear,
  type WeaponHandKind,
} from "./compare_slots_item_parse.js";

export type { CompareSlotPlanOptions, ParsedItemRequirements, WeaponHandKind };
export { classifyWeaponHandKind, parseItemTextRequirements };

export type WeaponSetNumber = 1 | 2 | 3;

export interface ParsedXmlEquippedItem {
  readonly id: number;
  readonly raw: string;
  readonly name: string;
  readonly baseName: string;
  readonly grantsSkill: boolean;
  readonly handKind: WeaponHandKind;
  readonly requirements: ParsedItemRequirements;
}

export interface ActiveItemSetSnapshot {
  readonly activeItemSetId: string;
  readonly activeWeaponSet: WeaponSetNumber;
  readonly itemsById: ReadonlyMap<number, ParsedXmlEquippedItem>;
  readonly slotItemByName: ReadonlyMap<string, ParsedXmlEquippedItem>;
}

export interface UnmetItemRequirement {
  readonly stat: "Level" | "Str" | "Dex" | "Int";
  readonly required: number;
  readonly current: number;
}

export interface CompareSlotPlanEntry {
  readonly slot: string;
  readonly slots: readonly string[];
  readonly atomicWeaponPair: boolean;
  readonly weaponSet?: WeaponSetNumber | undefined;
  readonly mainItemNames: readonly string[];
  readonly refItemNames: readonly string[];
  readonly hasGrantedSkill: boolean;
  readonly replacements: readonly {
    readonly slotName: string;
    readonly itemText: string | null;
    readonly itemName: string | null;
  }[];
}

export interface SkippedInactiveWeaponSetSlot {
  readonly slot: string;
  readonly weaponSet: WeaponSetNumber;
  readonly activeWeaponSet: WeaponSetNumber;
  readonly refItemName: string;
  readonly reason: "inactive_weapon_set";
}

export interface CompareSlotPlan {
  readonly mainActiveWeaponSet: WeaponSetNumber;
  readonly refActiveWeaponSet: WeaponSetNumber;
  readonly entries: readonly CompareSlotPlanEntry[];
  readonly skippedInactiveWeaponSet: readonly SkippedInactiveWeaponSetSlot[];
}

const SHARED_GEAR_SLOTS: readonly string[] = [
  "Helmet",
  "Body Armour",
  "Gloves",
  "Boots",
  "Amulet",
  "Ring 1",
  "Ring 2",
  "Belt",
];

const WEAPON_SET_SLOTS: Readonly<Record<WeaponSetNumber, readonly [string, string]>> = {
  1: ["Weapon 1", "Weapon 2"],
  2: ["Weapon 1 Swap", "Weapon 2 Swap"],
  3: ["Weapon 1 Set 3", "Weapon 2 Set 3"],
};

const ALL_WEAPON_SETS: readonly WeaponSetNumber[] = [1, 2, 3];

function parsePositiveInt(raw: string | undefined): number {
  const trimmed = raw?.trim() ?? "";
  return /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : 0;
}

function normalizeRawForCompare(raw: string | undefined): string {
  return raw === undefined ? "" : raw.replace(/\r\n?/g, "\n").trim();
}

function parseActiveWeaponSetFromSetHeader(header: string): WeaponSetNumber {
  const attrs = parseXmlAttributes(header);
  const wsNum = parsePositiveInt(attrs.weaponSet);
  if (wsNum === 1 || wsNum === 2 || wsNum === 3) return wsNum;
  if ((attrs.useSecondWeaponSet ?? "").trim().toLowerCase() === "true") return 2;
  return 1;
}

export function parseActiveItemSetSnapshot(
  xml: string,
  options?: CompareSlotPlanOptions,
): ActiveItemSetSnapshot {
  const itemsById = new Map<number, ParsedXmlEquippedItem>();
  const slotItemByName = new Map<string, ParsedXmlEquippedItem>();
  let activeItemSetId = "1";
  let activeWeaponSet: WeaponSetNumber = 1;

  const itemsBlock = findFirstXmlTag(xml, "Items");
  if (itemsBlock === null) {
    return { activeItemSetId, activeWeaponSet, itemsById, slotItemByName };
  }

  activeItemSetId = (parseXmlAttributes(itemsBlock.header).activeItemSet ?? "1").trim() || "1";
  const baseHandKindMap = getBaseHandKindMap(options);

  for (const itemBlock of findXmlTagBlocks(itemsBlock.inner, "Item")) {
    const id = parsePositiveInt(parseXmlAttributes(itemBlock.header).id);
    if (id <= 0) continue;
    const raw = decodeXmlEntities(stripXmlTagsLinear(itemBlock.inner)).trim();
    if (raw.length === 0) continue;
    const { name, baseName } = parseItemHeader(raw);
    itemsById.set(id, {
      id,
      raw,
      name,
      baseName,
      grantsSkill: hasGrantsSkillInRaw(raw),
      handKind: classifyWeaponHandKind(raw, baseName, { baseHandKindMap }),
      requirements: parseItemTextRequirements(raw),
    });
  }

  const applySlot = (slotBlock: XmlTagBlock): void => {
    const sAttrs = parseXmlAttributes(slotBlock.header);
    const slotName = decodeXmlEntities(sAttrs.name ?? "").trim();
    if (slotName.length === 0) return;
    const itemId = parsePositiveInt(sAttrs.itemId);
    if (itemId <= 0) {
      slotItemByName.delete(slotName);
      return;
    }
    const item = itemsById.get(itemId);
    if (item !== undefined) slotItemByName.set(slotName, item);
  };

  const itemSets = findXmlTagBlocks(itemsBlock.inner, "ItemSet");
  for (const slotBlock of findXmlTagBlocks(itemsBlock.inner, "Slot")) {
    const insideSet = itemSets.some((s) => slotBlock.start >= s.start && slotBlock.end <= s.end);
    if (!insideSet) applySlot(slotBlock);
  }

  if (itemSets.length > 0) {
    const chosenSet =
      itemSets.find((s) => (parseXmlAttributes(s.header).id ?? "").trim() === activeItemSetId) ??
      itemSets[0];
    if (chosenSet !== undefined) {
      activeWeaponSet = parseActiveWeaponSetFromSetHeader(chosenSet.header);
      for (const slotBlock of findXmlTagBlocks(chosenSet.inner, "Slot")) {
        applySlot(slotBlock);
      }
    }
  }

  return { activeItemSetId, activeWeaponSet, itemsById, slotItemByName };
}

function shouldPairWeaponSlots(
  mainW1: ParsedXmlEquippedItem | undefined,
  mainW2: ParsedXmlEquippedItem | undefined,
  refW1: ParsedXmlEquippedItem | undefined,
  refW2: ParsedXmlEquippedItem | undefined,
  w1Same: boolean,
  w2Same: boolean,
): boolean {
  const mainKind: WeaponHandKind = mainW1?.handKind ?? "empty";
  const refKind: WeaponHandKind = refW1?.handKind ?? "empty";
  const w2PresenceDiffers = (mainW2 !== undefined) !== (refW2 !== undefined);
  const involvesNon1hOrUnknown =
    mainKind === "2h" ||
    refKind === "2h" ||
    mainKind === "bow" ||
    refKind === "bow" ||
    mainKind === "unknown" ||
    refKind === "unknown";
  if (!involvesNon1hOrUnknown) return false;
  if (mainKind !== refKind) return true;
  if (w2PresenceDiffers) return true;
  return (
    mainKind === "unknown" &&
    refKind === "unknown" &&
    mainW2 !== undefined &&
    refW2 !== undefined &&
    !w1Same &&
    !w2Same
  );
}

export function buildCompareSlotPlan(
  mainXml: string,
  refXml: string,
  options?: CompareSlotPlanOptions,
): CompareSlotPlan {
  const baseHandKindMap = getBaseHandKindMap(options);
  const resolvedOpts: CompareSlotPlanOptions = { ...options, baseHandKindMap };
  const mainSnap = parseActiveItemSetSnapshot(mainXml, resolvedOpts);
  const refSnap = parseActiveItemSetSnapshot(refXml, resolvedOpts);
  const activeWs = mainSnap.activeWeaponSet;
  const entries: CompareSlotPlanEntry[] = [];
  const skippedInactiveWeaponSet: SkippedInactiveWeaponSetSlot[] = [];

  for (const ws of ALL_WEAPON_SETS) {
    const [w1Slot, w2Slot] = WEAPON_SET_SLOTS[ws];
    const mainW1 = mainSnap.slotItemByName.get(w1Slot);
    const mainW2 = mainSnap.slotItemByName.get(w2Slot);
    const refW1 = refSnap.slotItemByName.get(w1Slot);
    const refW2 = refSnap.slotItemByName.get(w2Slot);

    if (ws !== activeWs) {
      if (refW1 !== undefined) {
        skippedInactiveWeaponSet.push({
          slot: w1Slot,
          weaponSet: ws,
          activeWeaponSet: activeWs,
          refItemName: refW1.name,
          reason: "inactive_weapon_set",
        });
      }
      if (refW2 !== undefined) {
        skippedInactiveWeaponSet.push({
          slot: w2Slot,
          weaponSet: ws,
          activeWeaponSet: activeWs,
          refItemName: refW2.name,
          reason: "inactive_weapon_set",
        });
      }
      continue;
    }

    if (refW1 === undefined && refW2 === undefined) continue;
    const w1Same = normalizeRawForCompare(mainW1?.raw) === normalizeRawForCompare(refW1?.raw);
    const w2Same = normalizeRawForCompare(mainW2?.raw) === normalizeRawForCompare(refW2?.raw);
    if (w1Same && w2Same) continue;

    if (shouldPairWeaponSlots(mainW1, mainW2, refW1, refW2, w1Same, w2Same)) {
      const mainNames: string[] = [];
      if (mainW1 !== undefined) mainNames.push(mainW1.name);
      if (mainW2 !== undefined) mainNames.push(mainW2.name);
      const refNames: string[] = [];
      if (refW1 !== undefined) refNames.push(refW1.name);
      if (refW2 !== undefined) refNames.push(refW2.name);
      entries.push({
        slot: `${w1Slot} + ${w2Slot}`,
        slots: [w1Slot, w2Slot],
        atomicWeaponPair: true,
        weaponSet: ws,
        mainItemNames: mainNames,
        refItemNames: refNames,
        hasGrantedSkill:
          Boolean(mainW1?.grantsSkill) ||
          Boolean(mainW2?.grantsSkill) ||
          Boolean(refW1?.grantsSkill) ||
          Boolean(refW2?.grantsSkill),
        replacements: [
          { slotName: w1Slot, itemText: refW1?.raw ?? null, itemName: refW1?.name ?? null },
          { slotName: w2Slot, itemText: refW2?.raw ?? null, itemName: refW2?.name ?? null },
        ],
      });
    } else {
      if (refW1 !== undefined && !w1Same) {
        entries.push({
          slot: w1Slot,
          slots: [w1Slot],
          atomicWeaponPair: false,
          weaponSet: ws,
          mainItemNames: mainW1 !== undefined ? [mainW1.name] : [],
          refItemNames: [refW1.name],
          hasGrantedSkill: Boolean(mainW1?.grantsSkill) || refW1.grantsSkill,
          replacements: [{ slotName: w1Slot, itemText: refW1.raw, itemName: refW1.name }],
        });
      }
      if (refW2 !== undefined && !w2Same) {
        entries.push({
          slot: w2Slot,
          slots: [w2Slot],
          atomicWeaponPair: false,
          weaponSet: ws,
          mainItemNames: mainW2 !== undefined ? [mainW2.name] : [],
          refItemNames: [refW2.name],
          hasGrantedSkill: Boolean(mainW2?.grantsSkill) || refW2.grantsSkill,
          replacements: [{ slotName: w2Slot, itemText: refW2.raw, itemName: refW2.name }],
        });
      }
    }
  }

  for (const slotName of SHARED_GEAR_SLOTS) {
    const mainItem = mainSnap.slotItemByName.get(slotName);
    const refItem = refSnap.slotItemByName.get(slotName);
    if (refItem === undefined) continue;
    if (normalizeRawForCompare(mainItem?.raw) === normalizeRawForCompare(refItem.raw)) continue;
    entries.push({
      slot: slotName,
      slots: [slotName],
      atomicWeaponPair: false,
      mainItemNames: mainItem !== undefined ? [mainItem.name] : [],
      refItemNames: [refItem.name],
      hasGrantedSkill: Boolean(mainItem?.grantsSkill) || refItem.grantsSkill,
      replacements: [{ slotName, itemText: refItem.raw, itemName: refItem.name }],
    });
  }

  return {
    mainActiveWeaponSet: mainSnap.activeWeaponSet,
    refActiveWeaponSet: refSnap.activeWeaponSet,
    entries,
    skippedInactiveWeaponSet,
  };
}

export function computeFallbackUnmetRequirements(
  entry: CompareSlotPlanEntry,
  mainLevel: number | undefined,
  mainStats: Readonly<Record<string, unknown>> | undefined,
): UnmetItemRequirement[] {
  const maxReq = { level: 0, str: 0, dex: 0, int: 0 };
  for (const rep of entry.replacements) {
    if (rep.itemText === null) continue;
    const req = parseItemTextRequirements(rep.itemText);
    if (req.level > maxReq.level) maxReq.level = req.level;
    if (req.str > maxReq.str) maxReq.str = req.str;
    if (req.dex > maxReq.dex) maxReq.dex = req.dex;
    if (req.int > maxReq.int) maxReq.int = req.int;
  }
  const unmet: UnmetItemRequirement[] = [];
  if (mainLevel !== undefined && maxReq.level > 0 && mainLevel < maxReq.level) {
    unmet.push({ stat: "Level", required: maxReq.level, current: mainLevel });
  }
  if (mainStats !== undefined) {
    const checks: ReadonlyArray<readonly ["Str" | "Dex" | "Int", number]> = [
      ["Str", maxReq.str],
      ["Dex", maxReq.dex],
      ["Int", maxReq.int],
    ];
    for (const [stat, reqVal] of checks) {
      if (reqVal <= 0) continue;
      const curVal = readNumberOr(mainStats, stat, Number.NaN);
      if (Number.isFinite(curVal) && curVal < reqVal) {
        unmet.push({ stat, required: reqVal, current: Math.floor(curVal) });
      }
    }
  }
  return unmet;
}
