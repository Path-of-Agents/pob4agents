// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import type { StageIntervalPlan } from "./build_planner_tree.js";
import type { BuildPlannerInventorySlot, BuildPlannerLang } from "./build_planner_types.js";
import type { ParsedXmlItemSet, ParsedXmlItemsSection } from "./build_planner_xml.js";

export interface BuildItemsMappingResult {
  readonly inventorySlots: readonly BuildPlannerInventorySlot[];
  readonly flaskAndCharmSlotCount: number;
  readonly uniqueNamesEmitted: number;
  readonly uniqueNamesOmittedForLocale: number;
  readonly warnings: readonly string[];
}

interface InventorySlotTarget {
  readonly inventoryId: string;
  readonly slotX?: number | undefined;
  readonly slotY?: number | undefined;
  readonly isFlaskOrCharm: boolean;
}

interface ParsedItemSummary {
  readonly rarity: "UNIQUE" | "RARE" | "MAGIC" | "NORMAL" | "UNKNOWN";
  readonly title: string;
  readonly baseType: string;
  readonly highlightLines: readonly string[];
}

/**
 * Invariant (2): ALL flasks (`Flask 1..2`) and up to 6 charms (`Charm 1..6`) MUST emit under
 * `inventory_id: "Flask1"` with `slot_x: 0..7` — NEVER `Charm1` or `Trinket1`.
 */
const POB_SLOT_TO_INVENTORY: ReadonlyMap<string, InventorySlotTarget> = new Map<
  string,
  InventorySlotTarget
>([
  ["weapon 1", { inventoryId: "Weapon1", isFlaskOrCharm: false }],
  ["weapon 2", { inventoryId: "Offhand1", isFlaskOrCharm: false }],
  ["weapon 1 swap", { inventoryId: "Weapon2", isFlaskOrCharm: false }],
  ["weapon 2 swap", { inventoryId: "Offhand2", isFlaskOrCharm: false }],
  ["weapon 1 set 3", { inventoryId: "Weapon3", isFlaskOrCharm: false }],
  ["weapon 2 set 3", { inventoryId: "Offhand3", isFlaskOrCharm: false }],
  ["weapon 1 swap 2", { inventoryId: "Weapon3", isFlaskOrCharm: false }],
  ["weapon 2 swap 2", { inventoryId: "Offhand3", isFlaskOrCharm: false }],
  ["body armour", { inventoryId: "BodyArmour1", isFlaskOrCharm: false }],
  ["helmet", { inventoryId: "Helm1", isFlaskOrCharm: false }],
  ["gloves", { inventoryId: "Gloves1", isFlaskOrCharm: false }],
  ["boots", { inventoryId: "Boots1", isFlaskOrCharm: false }],
  ["amulet", { inventoryId: "Amulet1", isFlaskOrCharm: false }],
  ["belt", { inventoryId: "Belt1", isFlaskOrCharm: false }],
  ["ring 1", { inventoryId: "Ring1", isFlaskOrCharm: false }],
  ["ring 2", { inventoryId: "Ring2", isFlaskOrCharm: false }],
  ["ring 3", { inventoryId: "Ring3", isFlaskOrCharm: false }],
  ["flask 1", { inventoryId: "Flask1", slotX: 0, isFlaskOrCharm: true }],
  ["flask 2", { inventoryId: "Flask1", slotX: 1, isFlaskOrCharm: true }],
  ["charm 1", { inventoryId: "Flask1", slotX: 2, isFlaskOrCharm: true }],
  ["charm 2", { inventoryId: "Flask1", slotX: 3, isFlaskOrCharm: true }],
  ["charm 3", { inventoryId: "Flask1", slotX: 4, isFlaskOrCharm: true }],
  ["charm 4", { inventoryId: "Flask1", slotX: 5, isFlaskOrCharm: true }],
  ["charm 5", { inventoryId: "Flask1", slotX: 6, isFlaskOrCharm: true }],
  ["charm 6", { inventoryId: "Flask1", slotX: 7, isFlaskOrCharm: true }],
]);

const FORBIDDEN_INVENTORY_IDS: ReadonlySet<string> = new Set(["charm1", "trinket1"]);

const METADATA_LINE_PREFIXES = [
  "rarity:",
  "unique id:",
  "item level:",
  "levelreq:",
  "quality:",
  "sockets:",
  "implicits:",
  "variant:",
  "selected variant:",
  "has alt variant:",
  "armour:",
  "armourbasepercentile:",
  "evasion:",
  "evasionbasepercentile:",
  "energy shield:",
  "energyshieldbasepercentile:",
  "physical dps:",
  "elemental dps:",
  "radius:",
  "limited to:",
  "crafted:",
  "prefix:",
  "suffix:",
  "corrupted",
  "mirrored",
  "split",
  "unidentified",
] as const;

const MAX_HIGHLIGHT_MOD_LINES = 6;

function normalizeSlotLookupKey(slotName: string): string {
  return slotName.trim().toLowerCase().replace(/\s+/g, " ");
}

function isNonInventorySocketSlot(slotKey: string): boolean {
  return (
    slotKey.startsWith("jewel ") ||
    slotKey.includes("jewel socket") ||
    slotKey.includes("abyssal socket") ||
    slotKey.includes("rune #") ||
    slotKey === "arm 1" ||
    slotKey === "arm 2" ||
    slotKey === "leg 1" ||
    slotKey === "leg 2"
  );
}

function stripPoBModTags(line: string): string {
  let out = line.trim();
  while (out.startsWith("{")) {
    const close = out.indexOf("}");
    if (close < 0) {
      break;
    }
    out = out.slice(close + 1).trimStart();
  }
  return out;
}

function isMetadataItemLine(cleanLine: string): boolean {
  const low = cleanLine.toLowerCase();
  if (low.length === 0 || /^-{3,}$/.test(low)) {
    return true;
  }
  for (const prefix of METADATA_LINE_PREFIXES) {
    if (prefix.endsWith(":") ? low.startsWith(prefix) : low === prefix) {
      return true;
    }
  }
  return false;
}

function parseItemRawText(rawText: string): ParsedItemSummary {
  const lines = rawText
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .split("\n")
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0);

  let rarity: ParsedItemSummary["rarity"] = "UNKNOWN";
  let idx = 0;
  const first = lines[0] ?? "";
  if (first.toLowerCase().startsWith("rarity:")) {
    const rawRarity = first.slice("rarity:".length).trim().toUpperCase();
    if (
      rawRarity === "UNIQUE" ||
      rawRarity === "RARE" ||
      rawRarity === "MAGIC" ||
      rawRarity === "NORMAL"
    ) {
      rarity = rawRarity;
    }
    idx = 1;
  }

  const title = lines[idx] ?? "";
  let baseType = "";
  let bodyStart = idx + 1;

  if (rarity === "UNIQUE" || rarity === "RARE") {
    const nextLine = lines[idx + 1] ?? "";
    if (nextLine.length > 0 && !isMetadataItemLine(stripPoBModTags(nextLine))) {
      baseType = nextLine;
      bodyStart = idx + 2;
    } else {
      baseType = title;
    }
  } else {
    baseType = title;
  }

  const highlightLines: string[] = [];
  for (
    let i = bodyStart;
    i < lines.length && highlightLines.length < MAX_HIGHLIGHT_MOD_LINES;
    i += 1
  ) {
    const clean = stripPoBModTags(lines[i] ?? "");
    if (!isMetadataItemLine(clean)) {
      highlightLines.push(clean);
    }
  }

  return { rarity, title, baseType, highlightLines };
}

function escapeMarkupText(text: string): string {
  return text.replaceAll("{", "(").replaceAll("}", ")");
}

function formatItemAdditionalText(
  summary: ParsedItemSummary,
  lang: BuildPlannerLang,
): string | undefined {
  const lines: string[] = [];
  const safeTitle = escapeMarkupText(summary.title);
  const safeBase = escapeMarkupText(summary.baseType);

  if (summary.rarity === "UNIQUE" && safeTitle.length > 0) {
    lines.push(`<unique>{${safeTitle}}`);
    if (safeBase.length > 0 && safeBase !== safeTitle) {
      lines.push(`<silver>{${safeBase}}`);
    }
  } else if (summary.rarity === "RARE" && safeBase.length > 0) {
    lines.push(`<gold>{${safeBase}}`);
  } else if (summary.rarity === "MAGIC" && safeBase.length > 0) {
    lines.push(`<blue>{${safeBase}}`);
  } else if (safeBase.length > 0) {
    lines.push(`<silver>{${safeBase}}`);
  }

  if (summary.highlightLines.length > 0) {
    const header = lang === "zh-CN" ? "核心词缀" : lang === "zh-TW" ? "核心詞綴" : "Key Modifiers";
    const modBlock = summary.highlightLines.map((ln) => `- ${escapeMarkupText(ln)}`).join("\n");
    lines.push(`\n<grey>{${header}\n${modBlock}}`);
  }

  const joined = lines.join("\n").trim();
  return joined.length > 0 ? joined : undefined;
}

/**
 * Enforce Invariant (2) on any emitted inventory slot before serialization.
 */
export function assertValidInventorySlot(slot: BuildPlannerInventorySlot): void {
  const invLow = slot.inventory_id.toLowerCase();
  if (FORBIDDEN_INVENTORY_IDS.has(invLow)) {
    throw new AppError(
      "POE2-SCHEMA-INVARIANT",
      "SchemaValidationError",
      `Forbidden inventory_id '${slot.inventory_id}'; PoE2 1.0 flasks and charms must emit under 'Flask1' with slot_x 0..7.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { inventoryId: slot.inventory_id } },
    );
  }
  if (slot.inventory_id === "Flask1") {
    const sx = slot.slot_x;
    if (sx === undefined || !Number.isInteger(sx) || sx < 0 || sx > 7) {
      throw new AppError(
        "POE2-SCHEMA-RANGE",
        "SchemaValidationError",
        `Invalid Flask1 slot_x '${String(sx)}'; expected integer in 0..7 (0..1 flasks, 2..7 charms).`,
        { exitCode: EXIT_CODES.INVALID_ARGS, details: { slotX: sx } },
      );
    }
  }
}

interface ConvertedItemSetResult {
  readonly slots: readonly BuildPlannerInventorySlot[];
  readonly uniqueNamesEmitted: number;
  readonly uniqueNamesOmittedForLocale: number;
}

function convertItemSetSlots(
  itemSet: ParsedXmlItemSet,
  itemsById: ReadonlyMap<number, string>,
  lang: BuildPlannerLang,
  includeUniqueName: boolean,
  warnings: Set<string>,
): ConvertedItemSetResult {
  const out: BuildPlannerInventorySlot[] = [];
  const seenTargetKeys = new Set<string>();
  let uniqueNamesEmitted = 0;
  let uniqueNamesOmittedForLocale = 0;

  for (const ref of itemSet.slots) {
    const slotKey = normalizeSlotLookupKey(ref.slotName);
    if (isNonInventorySocketSlot(slotKey)) {
      continue;
    }
    const target = POB_SLOT_TO_INVENTORY.get(slotKey);
    if (target === undefined) {
      warnings.add(`Skipped unsupported inventory slot '${ref.slotName}' in .build export.`);
      continue;
    }
    const rawText = itemsById.get(ref.itemId);
    if (rawText === undefined || rawText.trim().length === 0) {
      continue;
    }
    const targetKey = `${target.inventoryId}:${target.slotX ?? 0}:${target.slotY ?? 0}`;
    if (seenTargetKeys.has(targetKey)) {
      continue;
    }
    seenTargetKeys.add(targetKey);

    const parsed = parseItemRawText(rawText);
    let uniqueName: string | undefined;
    if (parsed.rarity === "UNIQUE" && parsed.title.length > 0) {
      if (includeUniqueName) {
        uniqueName = parsed.title;
        uniqueNamesEmitted += 1;
      } else {
        uniqueNamesOmittedForLocale += 1;
      }
    }

    const additionalText = formatItemAdditionalText(parsed, lang);
    const slotObj: BuildPlannerInventorySlot = {
      inventory_id: target.inventoryId,
      ...(target.slotX !== undefined ? { slot_x: target.slotX } : {}),
      ...(target.slotY !== undefined ? { slot_y: target.slotY } : {}),
      ...(uniqueName !== undefined ? { unique_name: uniqueName } : {}),
      ...(additionalText !== undefined ? { additional_text: additionalText } : {}),
    };
    assertValidInventorySlot(slotObj);
    out.push(slotObj);
  }

  return { slots: out, uniqueNamesEmitted, uniqueNamesOmittedForLocale };
}

function slotSignature(slot: BuildPlannerInventorySlot): string {
  return `${slot.inventory_id}\0${slot.slot_x ?? 0}\0${slot.slot_y ?? 0}\0${slot.unique_name ?? ""}\0${slot.additional_text ?? ""}`;
}

export function buildPlannerInventorySlotsFromXml(params: {
  readonly itemsSection: ParsedXmlItemsSection;
  readonly lang: BuildPlannerLang;
  readonly includeUniqueName: boolean;
  readonly mergeStages: boolean;
  readonly stagePlans: readonly StageIntervalPlan[];
}): BuildItemsMappingResult {
  const { itemsSection, lang, includeUniqueName, mergeStages, stagePlans } = params;
  const warnings = new Set<string>();

  if (itemsSection.itemSets.length === 0 || itemsSection.itemsById.size === 0) {
    return {
      inventorySlots: [],
      flaskAndCharmSlotCount: 0,
      uniqueNamesEmitted: 0,
      uniqueNamesOmittedForLocale: 0,
      warnings: [],
    };
  }

  let inventorySlots: BuildPlannerInventorySlot[];
  let uniqueNamesEmitted = 0;
  let uniqueNamesOmittedForLocale = 0;

  if (mergeStages && stagePlans.length > 1 && itemsSection.itemSets.length === stagePlans.length) {
    interface TrackedSlot {
      readonly base: BuildPlannerInventorySlot;
      readonly stageIndices: number[];
    }
    const orderedKeys: string[] = [];
    const tracked = new Map<string, TrackedSlot>();

    for (let sIdx = 0; sIdx < stagePlans.length; sIdx += 1) {
      const set = itemsSection.itemSets[sIdx];
      if (set === undefined) continue;
      const converted = convertItemSetSlots(
        set,
        itemsSection.itemsById,
        lang,
        includeUniqueName,
        warnings,
      );
      uniqueNamesEmitted += converted.uniqueNamesEmitted;
      uniqueNamesOmittedForLocale += converted.uniqueNamesOmittedForLocale;
      for (const slot of converted.slots) {
        const key = slotSignature(slot);
        let entry = tracked.get(key);
        if (entry === undefined) {
          entry = { base: slot, stageIndices: [] };
          tracked.set(key, entry);
          orderedKeys.push(key);
        }
        if (entry.stageIndices[entry.stageIndices.length - 1] !== sIdx) {
          entry.stageIndices.push(sIdx);
        }
      }
    }

    inventorySlots = [];
    for (const key of orderedKeys) {
      const entry = tracked.get(key);
      if (entry === undefined || entry.stageIndices.length === 0) continue;
      let spanStart = entry.stageIndices[0] ?? 0;
      let spanEnd = spanStart;
      const emitSpan = (startIdx: number, endIdx: number): void => {
        const interval: readonly [number, number] = [
          stagePlans[startIdx]?.levelInterval[0] ?? 1,
          stagePlans[endIdx]?.levelInterval[1] ?? 100,
        ];
        const mergedSlot: BuildPlannerInventorySlot = {
          ...entry.base,
          level_interval: interval,
        };
        assertValidInventorySlot(mergedSlot);
        inventorySlots.push(mergedSlot);
      };
      for (let k = 1; k < entry.stageIndices.length; k += 1) {
        const cur = entry.stageIndices[k] ?? spanEnd;
        if (cur === spanEnd + 1) {
          spanEnd = cur;
        } else {
          emitSpan(spanStart, spanEnd);
          spanStart = cur;
          spanEnd = cur;
        }
      }
      emitSpan(spanStart, spanEnd);
    }
  } else {
    if (
      mergeStages &&
      stagePlans.length > 1 &&
      itemsSection.itemSets.length > 1 &&
      itemsSection.itemSets.length !== stagePlans.length
    ) {
      warnings.add(
        `ItemSet count (${itemsSection.itemSets.length}) does not match Spec stage count (${stagePlans.length}); exported active ItemSet #${itemsSection.activeItemSetId}.`,
      );
    }
    const activeSet =
      itemsSection.itemSets.find((s) => s.id === itemsSection.activeItemSetId) ??
      itemsSection.itemSets[0];
    if (activeSet === undefined) {
      return {
        inventorySlots: [],
        flaskAndCharmSlotCount: 0,
        uniqueNamesEmitted: 0,
        uniqueNamesOmittedForLocale: 0,
        warnings: [...warnings],
      };
    }
    const converted = convertItemSetSlots(
      activeSet,
      itemsSection.itemsById,
      lang,
      includeUniqueName,
      warnings,
    );
    inventorySlots = [...converted.slots];
    uniqueNamesEmitted = converted.uniqueNamesEmitted;
    uniqueNamesOmittedForLocale = converted.uniqueNamesOmittedForLocale;
  }

  let flaskAndCharmSlotCount = 0;
  for (const slot of inventorySlots) {
    if (slot.inventory_id === "Flask1") {
      flaskAndCharmSlotCount += 1;
    }
  }

  return {
    inventorySlots,
    flaskAndCharmSlotCount,
    uniqueNamesEmitted,
    uniqueNamesOmittedForLocale,
    warnings: [...warnings],
  };
}
