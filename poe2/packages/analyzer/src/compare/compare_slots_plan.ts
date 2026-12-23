// SPDX-License-Identifier: GPL-3.0-only
import { decodeXmlEntities } from "@pob4agents/build-import";
import { readNumberOr } from "@pob4agents/core";
import {
  findFirstXmlTag,
  findXmlTagBlocks,
  parseXmlAttributes,
  type XmlTagBlock,
} from "../xml_utils.js";

export type WeaponSetNumber = 1 | 2 | 3;
export type WeaponHandKind = "empty" | "1h" | "2h" | "bow";

export interface ParsedItemRequirements {
  readonly level: number;
  readonly str: number;
  readonly dex: number;
  readonly int: number;
}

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

const ITEM_META_LINE_RE =
  /^(?:Rarity|Item Class|Unique ID|Item Level|Quality|Sockets|LevelReq|Requires|Implicits|Variant|Selected Variant|Crafted|Prefix|Suffix|Radius|Limited to|Armour|Evasion|Energy Shield|Ward|Runic Ward|Block|Physical Damage|Elemental Damage|Chaos Damage|Critical|Attacks per Second|----)/i;

const TWO_HAND_CLASS_RE =
  /\b(?:crossbows?|quarterstaves|quarterstaff|staves|staff|warstaves|warstaff|two hand|two-hand|talismans?|fishing rods?)\b/i;
const BOW_CLASS_RE = /\bbows?\b/i;
const ONE_HAND_CLASS_RE =
  /\b(?:wands?|sceptres?|daggers?|claws?|spears?|flails?|one hand|one-hand|shields?|bucklers?|foci|focus|quivers?)\b/i;

const TWO_HAND_BASE_RE =
  /\b(?:crossbow|quarterstaff|staff|warstaff|talisman|greathammer|greatclub|greataxe|greatsword|greatblade|maul|sledgehammer|two hand|two-hand|fishing rod)\b/i;
const BOW_BASE_RE = /\bbow\b/i;

function parsePositiveInt(raw: string | undefined): number {
  const trimmed = raw?.trim() ?? "";
  return /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : 0;
}

function normalizeRawForCompare(raw: string | undefined): string {
  return raw === undefined ? "" : raw.replace(/\r\n?/g, "\n").trim();
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiAlphaNum(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function isAsciiSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 13 || code === 10;
}

function parseLeadingUint(text: string): number {
  let i = 0;
  const len = text.length;
  while (i < len && isAsciiSpace(text.charCodeAt(i))) i += 1;
  const start = i;
  while (i < len && isAsciiDigit(text.charCodeAt(i))) i += 1;
  return i > start ? Number.parseInt(text.slice(start, i), 10) : 0;
}

function extractRequiresTail(line: string): string | null {
  const lower = line.toLowerCase();
  const len = lower.length;
  let pos = 0;
  while (pos < len) {
    const idx = lower.indexOf("requires", pos);
    if (idx < 0) return null;
    const beforeOk = idx === 0 || !isAsciiAlphaNum(lower.charCodeAt(idx - 1));
    const afterIdx = idx + 8;
    const afterOk = afterIdx < len && !isAsciiAlphaNum(lower.charCodeAt(afterIdx));
    if (beforeOk && afterOk) {
      return line.slice(afterIdx);
    }
    pos = idx + 8;
  }
  return null;
}

function scanRequiresTailLinear(
  rest: string,
  acc: { level: number; str: number; dex: number; int: number },
): void {
  const lower = rest.toLowerCase();
  const len = lower.length;
  let i = 0;
  let noMoreCloseParen = false;

  while (i < len) {
    const ch = lower.charCodeAt(i);
    if (
      ch === 108 &&
      lower.startsWith("level", i) &&
      (i === 0 || !isAsciiAlphaNum(lower.charCodeAt(i - 1))) &&
      i + 5 < len &&
      isAsciiSpace(lower.charCodeAt(i + 5))
    ) {
      let j = i + 5;
      while (j < len && isAsciiSpace(lower.charCodeAt(j))) j += 1;
      const dStart = j;
      while (j < len && isAsciiDigit(lower.charCodeAt(j))) j += 1;
      if (j > dStart) {
        acc.level = Math.max(acc.level, Number.parseInt(lower.slice(dStart, j), 10));
      }
      i = j;
      continue;
    }

    if (isAsciiDigit(ch)) {
      const dStart = i;
      while (i < len && isAsciiDigit(lower.charCodeAt(i))) i += 1;
      const num = Number.parseInt(lower.slice(dStart, i), 10);
      let j = i;
      while (j < len && isAsciiSpace(lower.charCodeAt(j))) j += 1;
      if (j < len && lower.charCodeAt(j) === 40 && !noMoreCloseParen) {
        const closeIdx = lower.indexOf(")", j + 1);
        if (closeIdx >= 0) {
          j = closeIdx + 1;
          while (j < len && isAsciiSpace(lower.charCodeAt(j))) j += 1;
        } else {
          noMoreCloseParen = true;
        }
      }
      if (j + 3 <= len) {
        const token = lower.slice(j, j + 3);
        const boundaryOk = j + 3 === len || !isAsciiAlphaNum(lower.charCodeAt(j + 3));
        if (boundaryOk && (token === "str" || token === "dex" || token === "int")) {
          if (token === "str") acc.str = Math.max(acc.str, num);
          else if (token === "dex") acc.dex = Math.max(acc.dex, num);
          else acc.int = Math.max(acc.int, num);
          i = j + 3;
        }
      }
      continue;
    }

    i += 1;
  }
}

function hasGrantsSkillInRaw(rawText: string): boolean {
  for (const rawLine of rawText.split("\n")) {
    const lower = rawLine.trim().toLowerCase();
    if (lower.includes("grants skill:")) return true;
    if (lower.startsWith("grants level ") && lower.includes(" skill:")) return true;
  }
  return false;
}

export function parseItemTextRequirements(rawText: string): ParsedItemRequirements {
  const acc = { level: 0, str: 0, dex: 0, int: 0 };
  let inReqBlock = false;

  for (const rawLine of rawText.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("----")) {
      inReqBlock = false;
      continue;
    }
    const lower = line.toLowerCase();
    if (lower === "requirements:") {
      inReqBlock = true;
      continue;
    }
    if (lower.startsWith("levelreq:")) {
      acc.level = Math.max(acc.level, parseLeadingUint(line.slice("levelreq:".length)));
    } else if (lower.startsWith("requires level:")) {
      acc.level = Math.max(acc.level, parseLeadingUint(line.slice("requires level:".length)));
    }
    const reqTail = extractRequiresTail(line);
    if (reqTail !== null) {
      scanRequiresTailLinear(reqTail, acc);
      continue;
    }
    if (inReqBlock) {
      if (lower.startsWith("level:")) {
        acc.level = Math.max(acc.level, parseLeadingUint(line.slice("level:".length)));
      } else if (lower.startsWith("str:") || lower.startsWith("strength:")) {
        const colon = line.indexOf(":");
        acc.str = Math.max(acc.str, parseLeadingUint(line.slice(colon + 1)));
      } else if (lower.startsWith("dex:") || lower.startsWith("dexterity:")) {
        const colon = line.indexOf(":");
        acc.dex = Math.max(acc.dex, parseLeadingUint(line.slice(colon + 1)));
      } else if (lower.startsWith("int:") || lower.startsWith("intelligence:")) {
        const colon = line.indexOf(":");
        acc.int = Math.max(acc.int, parseLeadingUint(line.slice(colon + 1)));
      }
    }
  }
  return acc;
}

export function classifyWeaponHandKind(rawText: string, baseName: string): WeaponHandKind {
  let itemClass = "";
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^Item Class:/i.test(line)) {
      itemClass = line.slice("Item Class:".length).trim();
      break;
    }
  }
  if (itemClass.length > 0) {
    if (TWO_HAND_CLASS_RE.test(itemClass)) return "2h";
    if (BOW_CLASS_RE.test(itemClass)) return "bow";
    if (ONE_HAND_CLASS_RE.test(itemClass)) return "1h";
  }
  const baseLower = baseName.trim().toLowerCase();
  if (baseLower.length === 0) return "empty";
  if (TWO_HAND_BASE_RE.test(baseLower)) return "2h";
  if (BOW_BASE_RE.test(baseLower)) return "bow";
  return "1h";
}

function parseItemHeader(rawText: string): { readonly name: string; readonly baseName: string } {
  const headers: string[] = [];
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || /^(?:Rarity|Item Class):/i.test(line)) continue;
    if (ITEM_META_LINE_RE.test(line)) break;
    headers.push(line);
    if (headers.length >= 2) break;
  }
  if (headers.length === 0) return { name: "Unknown Item", baseName: "" };
  if (headers.length === 1) {
    const only = decodeXmlEntities(headers[0] ?? "");
    return { name: only, baseName: only };
  }
  const title = decodeXmlEntities(headers[0] ?? "");
  const base = decodeXmlEntities(headers[1] ?? "");
  return { name: `${title}, ${base}`, baseName: base };
}

function parseActiveWeaponSetFromSetHeader(header: string): WeaponSetNumber {
  const attrs = parseXmlAttributes(header);
  const wsNum = parsePositiveInt(attrs.weaponSet);
  if (wsNum === 1 || wsNum === 2 || wsNum === 3) return wsNum;
  if ((attrs.useSecondWeaponSet ?? "").trim().toLowerCase() === "true") return 2;
  return 1;
}

export function parseActiveItemSetSnapshot(xml: string): ActiveItemSetSnapshot {
  const itemsById = new Map<number, ParsedXmlEquippedItem>();
  const slotItemByName = new Map<string, ParsedXmlEquippedItem>();
  let activeItemSetId = "1";
  let activeWeaponSet: WeaponSetNumber = 1;

  const itemsBlock = findFirstXmlTag(xml, "Items");
  if (itemsBlock === null) {
    return { activeItemSetId, activeWeaponSet, itemsById, slotItemByName };
  }

  activeItemSetId = (parseXmlAttributes(itemsBlock.header).activeItemSet ?? "1").trim() || "1";

  for (const itemBlock of findXmlTagBlocks(itemsBlock.inner, "Item")) {
    const id = parsePositiveInt(parseXmlAttributes(itemBlock.header).id);
    if (id <= 0) continue;
    const raw = decodeXmlEntities(itemBlock.inner).trim();
    if (raw.length === 0) continue;
    const { name, baseName } = parseItemHeader(raw);
    itemsById.set(id, {
      id,
      raw,
      name,
      baseName,
      grantsSkill: hasGrantsSkillInRaw(raw),
      handKind: classifyWeaponHandKind(raw, baseName),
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
): boolean {
  const mainKind: WeaponHandKind = mainW1?.handKind ?? "empty";
  const refKind: WeaponHandKind = refW1?.handKind ?? "empty";
  const involves2hOrBow =
    mainKind === "2h" || refKind === "2h" || mainKind === "bow" || refKind === "bow";
  if (!involves2hOrBow) return false;
  if (mainKind !== refKind) return true;
  return (mainW2 !== undefined) !== (refW2 !== undefined);
}

export function buildCompareSlotPlan(mainXml: string, refXml: string): CompareSlotPlan {
  const mainSnap = parseActiveItemSetSnapshot(mainXml);
  const refSnap = parseActiveItemSetSnapshot(refXml);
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

    if (shouldPairWeaponSlots(mainW1, mainW2, refW1, refW2)) {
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
