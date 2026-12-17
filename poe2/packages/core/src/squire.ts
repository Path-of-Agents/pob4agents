// SPDX-License-Identifier: GPL-3.0-only
import {
  SQUIRE_EQUIPMENT_SLOT_NAMES,
  type SquireDefensiveOffhandKind,
  type SquireDefensiveOffhandRisk,
  type SquireEquipmentSlotName,
} from "@pob4agents/schema";
import { AppError, EXIT_CODES } from "./errors.js";
import { normalizePoe2EquipmentSlot } from "./guardrails/gates.js";
import { echoArg } from "./text.js";

export const SQUIRE_EQUIPMENT_SLOTS: readonly SquireEquipmentSlotName[] =
  SQUIRE_EQUIPMENT_SLOT_NAMES;

export const SQUIRE_EQUIPMENT_SLOT_SET: ReadonlySet<string> = new Set(SQUIRE_EQUIPMENT_SLOT_NAMES);

export const SQUIRE_ASCENDANCY_NODE_ID = 52006 as const;
export const SQUIRE_ASCENDANCY_NODE_NAME = "Esteemed Mentor" as const;
export const SQUIRE_SKILL_ID = "SquireCompanionPlayer" as const;
export const SQUIRE_SUPPORT_SKILL_ID = "SquireCompanionSupport" as const;
export const SQUIRE_GEM_ID = "Metadata/Items/Gems/SkillGemSquireCompanion" as const;
export const SQUIRE_GEM_GAME_ID = "Metadata/Items/Gems/SkillGemAscendancySquireCompanion" as const;
export const SQUIRE_SKILL_NAME = "Summon Squire" as const;
export const SQUIRE_SKILL_NAME_ZH_CN = "召唤侍从" as const;
export const SQUIRE_SKILL_NAME_ZH_TW = "召喚侍從" as const;
export const SQUIRE_HIDDEN_OFFHAND_STAT =
  "does_not_use_item_granted_skills_except_block_parry" as const;
export const SQUIRE_ITEM_SET_TITLE_PREFIX = "[Squire]" as const;
export const SQUIRE_DEFAULT_ITEM_SET_TITLE = "[Squire] Equipment" as const;

const SQUIRE_PREFIX_LOWER = SQUIRE_ITEM_SET_TITLE_PREFIX.toLowerCase();
const SQUIRE_NAME_ALIASES: ReadonlySet<string> = new Set([
  "summon squire",
  "squirecompanion",
  "squirecompanionplayer",
  SQUIRE_SKILL_NAME_ZH_CN,
  SQUIRE_SKILL_NAME_ZH_TW,
]);
const SQUIRE_GEM_IDS_LOWER: ReadonlySet<string> = new Set([
  SQUIRE_GEM_ID.toLowerCase(),
  SQUIRE_GEM_GAME_ID.toLowerCase(),
  "metadata/items/gem/skillgemascendancysquirecompanion",
  "metadata/items/gem/skillgemsquirecompanion",
]);

const SHIELD_ITEM_TYPES: ReadonlySet<string> = new Set(["shield"]);
const PARRY_ITEM_TYPES: ReadonlySet<string> = new Set(["buckler"]);
const GRANTS_SKILL_PREFIX = "grants skill:";
const GRANTS_RAISE_SHIELD_SUFFIX = "raise shield";
const GRANTS_PARRY_SUFFIXES: readonly string[] = ["parry", "off-hand parry", "offhand parry"];

export function isSquireEquipmentSlotName(slot: string): slot is SquireEquipmentSlotName {
  return SQUIRE_EQUIPMENT_SLOT_SET.has(slot);
}

/**
 * Normalize and validate a CLI slot argument for `pob2 items --squire --slot <slot>`.
 * Rejects player-only slots (e.g. `Ring 1`, `Amulet`, `Belt`, `Flask 1`) with `POE2-INVALID-SLOT`.
 */
export function normalizeSquireEquipmentSlot(raw: string): SquireEquipmentSlotName {
  const canon = normalizePoe2EquipmentSlot(raw, { command: "items --squire" });
  if (isSquireEquipmentSlotName(canon)) {
    return canon;
  }
  throw new AppError(
    "POE2-INVALID-SLOT",
    "InvalidArgs",
    `[POE2-INVALID-SLOT] Slot '${echoArg(canon)}' is not a Knight Squire equipment slot. Valid Squire slots (6): ${SQUIRE_EQUIPMENT_SLOT_NAMES.join(", ")}.`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      details: { slot: canon, validSquireSlots: SQUIRE_EQUIPMENT_SLOT_NAMES },
    },
  );
}

export function formatSquireItemSetTitle(variantName?: string): string {
  const trimmed = variantName?.trim() ?? "";
  if (trimmed.length === 0 || trimmed.toLowerCase() === "default") {
    return SQUIRE_DEFAULT_ITEM_SET_TITLE;
  }
  return `${SQUIRE_ITEM_SET_TITLE_PREFIX} ${trimmed}`;
}

/**
 * Linear-time, case-insensitive parser for `[Squire]` ItemSet titles matching
 * `assets/lua/agent_probes.lua` prefix detection with zero regex backtracking.
 */
export function parseSquireItemSetTitle(title: string): {
  readonly isSquire: boolean;
  readonly variantName?: string;
} {
  const trimmed = title.trim();
  if (trimmed.length < SQUIRE_PREFIX_LOWER.length) {
    return { isSquire: false };
  }
  const head = trimmed.slice(0, SQUIRE_PREFIX_LOWER.length).toLowerCase();
  if (head !== SQUIRE_PREFIX_LOWER) {
    return { isSquire: false };
  }
  const rest = trimmed.slice(SQUIRE_PREFIX_LOWER.length);
  if (rest.length === 0) {
    return { isSquire: true };
  }
  const firstCh = rest.charCodeAt(0);
  if (firstCh !== 32 && firstCh !== 9 && firstCh !== 58 && firstCh !== 45) {
    return { isSquire: false };
  }
  const label = rest.replace(/^[\s:-]+/, "").trim();
  if (label.length === 0 || label.toLowerCase() === "equipment") {
    return { isSquire: true };
  }
  return { isSquire: true, variantName: label };
}

export function isSquireItemSetTitle(title: string): boolean {
  return parseSquireItemSetTitle(title).isSquire;
}

export function selectSquireItemSetForActiveSet<
  T extends { readonly id: number | string; readonly title: string },
>(itemSets: readonly T[], activeItemSetId: number | string | null): T | null {
  const squireSets = itemSets.filter((s) => isSquireItemSetTitle(s.title));
  if (squireSets.length === 0) {
    return null;
  }
  const activeKey = activeItemSetId !== null ? String(activeItemSetId) : "";
  const activeSet =
    activeKey.length > 0 ? itemSets.find((s) => String(s.id) === activeKey) : undefined;
  const activeTitle = activeSet?.title.trim() ?? "";
  if (activeTitle.length > 0 && !isSquireItemSetTitle(activeTitle)) {
    const activeLow = activeTitle.toLowerCase();
    const byVariant = squireSets.find((s) => {
      const parsed = parseSquireItemSetTitle(s.title);
      return parsed.variantName !== undefined && parsed.variantName.toLowerCase() === activeLow;
    });
    if (byVariant !== undefined) {
      return byVariant;
    }
    if (activeLow === "default") {
      const defSet = squireSets.find(
        (s) => parseSquireItemSetTitle(s.title).variantName === undefined,
      );
      if (defSet !== undefined) {
        return defSet;
      }
    }
  }
  return squireSets[0] ?? null;
}

export function isSquireSkillGemIdentity(gem: {
  readonly skillId?: string | undefined;
  readonly gemId?: string | undefined;
  readonly nameSpec?: string | undefined;
  readonly name?: string | undefined;
}): boolean {
  const sid = (gem.skillId ?? "").trim().toLowerCase();
  if (sid === "squirecompanionplayer" || sid === "squirecompanionsupport") {
    return true;
  }
  const gid = (gem.gemId ?? "").trim().replaceAll("\\", "/").toLowerCase();
  if (gid.length > 0 && SQUIRE_GEM_IDS_LOWER.has(gid)) {
    return true;
  }
  const nSpec = (gem.nameSpec ?? "").trim().toLowerCase();
  if (nSpec.length > 0 && SQUIRE_NAME_ALIASES.has(nSpec)) {
    return true;
  }
  const nm = (gem.name ?? "").trim().toLowerCase();
  return nm.length > 0 && SQUIRE_NAME_ALIASES.has(nm);
}

function stripLeadingModTags(line: string): string {
  let cur = line.trim();
  while (cur.startsWith("{")) {
    const end = cur.indexOf("}");
    if (end < 0) {
      break;
    }
    cur = cur.slice(end + 1).trimStart();
  }
  return cur;
}

function parseGrantedSkillNameFromLine(rawLine: string): string | null {
  const clean = stripLeadingModTags(rawLine);
  if (!clean.toLowerCase().startsWith(GRANTS_SKILL_PREFIX)) {
    return null;
  }
  let rest = clean.slice(GRANTS_SKILL_PREFIX.length).trim();
  if (rest.toLowerCase().startsWith("level ")) {
    const afterLevel = rest.slice(6).trimStart();
    let digitEnd = 0;
    while (digitEnd < afterLevel.length) {
      const code = afterLevel.charCodeAt(digitEnd);
      if (code < 48 || code > 57) {
        break;
      }
      digitEnd += 1;
    }
    if (digitEnd > 0) {
      rest = afterLevel.slice(digitEnd).trim();
    }
  }
  return rest.length > 0 ? rest.toLowerCase() : null;
}

export function classifySquireDefensiveOffhandItem(item: {
  readonly slot: SquireEquipmentSlotName;
  readonly itemType?: string | undefined;
  readonly baseName?: string | undefined;
  readonly raw?: string | undefined;
}): SquireDefensiveOffhandKind | undefined {
  if (item.slot !== "Weapon 2") {
    return undefined;
  }
  const typeLow = (item.itemType ?? "").trim().toLowerCase();
  const baseLow = (item.baseName ?? "").trim().toLowerCase();
  const raw = item.raw ?? "";

  if (raw.length > 0) {
    for (const rawLine of raw.split(/\r?\n/)) {
      const granted = parseGrantedSkillNameFromLine(rawLine);
      if (granted === null) {
        continue;
      }
      if (GRANTS_PARRY_SUFFIXES.some((s) => granted === s || granted.startsWith(`${s} `))) {
        return "parry";
      }
      if (
        granted === GRANTS_RAISE_SHIELD_SUFFIX ||
        granted.startsWith(`${GRANTS_RAISE_SHIELD_SUFFIX} `)
      ) {
        return "shield";
      }
    }
  }

  if (PARRY_ITEM_TYPES.has(typeLow) || baseLow.endsWith(" buckler") || baseLow === "buckler") {
    return "parry";
  }
  if (
    SHIELD_ITEM_TYPES.has(typeLow) ||
    baseLow.endsWith(" shield") ||
    baseLow.endsWith(" targe") ||
    baseLow === "shield"
  ) {
    return "shield";
  }
  return undefined;
}

export function detectSquireDefensiveOffhandRisk(
  slots: ReadonlyArray<{
    readonly slot: SquireEquipmentSlotName;
    readonly name: string;
    readonly itemType?: string | undefined;
    readonly baseName?: string | undefined;
    readonly raw?: string | undefined;
  }>,
): SquireDefensiveOffhandRisk | undefined {
  const offhand = slots.find((s) => s.slot === "Weapon 2");
  if (offhand === undefined) {
    return undefined;
  }
  const kind = classifySquireDefensiveOffhandItem(offhand);
  if (kind === undefined) {
    return undefined;
  }
  const label = kind === "parry" ? "Parry off-hand / Buckler" : "Shield (Raise Shield)";
  return {
    detected: true,
    slot: "Weapon 2",
    itemName: offhand.name,
    kind,
    hiddenStat: SQUIRE_HIDDEN_OFFHAND_STAT,
    reason: `Squire off-hand '${offhand.name}' (${label}) can trigger defensive block/parry AI loops due to hidden stat '${SQUIRE_HIDDEN_OFFHAND_STAT}'; verify in-game attack cadence if Squire DPS feels stalled.`,
  };
}

export interface ParsedXmlSquireItemSet {
  readonly id: number | string;
  readonly title: string;
  readonly slots: ReadonlyArray<{
    readonly name: SquireEquipmentSlotName;
    readonly itemId: number;
  }>;
}

export interface ParsedXmlSquireSignals {
  readonly hasAscendancyNode: boolean;
  readonly hasSquireSkill: boolean;
  readonly hasSquireItemSet: boolean;
  readonly activeItemSetId: number | string | null;
  readonly itemSets: readonly ParsedXmlSquireItemSet[];
}

function unescapeXmlAttrValue(raw: string): string {
  if (!raw.includes("&")) {
    return raw;
  }
  return raw
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function readXmlTagAttr(tag: string, attrName: string): string | undefined {
  const needleEq = `${attrName}=`;
  let pos = 0;
  while (pos < tag.length) {
    const idx = tag.indexOf(needleEq, pos);
    if (idx < 0) {
      return undefined;
    }
    if (idx > 0) {
      const prev = tag.charCodeAt(idx - 1);
      if (prev !== 32 && prev !== 9 && prev !== 10 && prev !== 13) {
        pos = idx + needleEq.length;
        continue;
      }
    }
    const quoteIdx = idx + needleEq.length;
    const quote = tag[quoteIdx];
    if (quote !== '"' && quote !== "'") {
      pos = quoteIdx;
      continue;
    }
    const endQuote = tag.indexOf(quote, quoteIdx + 1);
    if (endQuote < 0) {
      return undefined;
    }
    return unescapeXmlAttrValue(tag.slice(quoteIdx + 1, endQuote));
  }
  return undefined;
}

function parseItemSetIdValue(raw: string | undefined): number | string {
  const trimmed = (raw ?? "").trim();
  if (/^[1-9]\d*$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isSafeInteger(num)) {
      return num;
    }
  }
  return trimmed || "1";
}

function parseXmlSquireSlots(body: string): ReadonlyArray<{
  readonly name: SquireEquipmentSlotName;
  readonly itemId: number;
}> {
  const out: Array<{ readonly name: SquireEquipmentSlotName; readonly itemId: number }> = [];
  let pos = 0;
  while (pos < body.length) {
    const start = body.indexOf("<Slot", pos);
    if (start < 0) {
      break;
    }
    const nextChar = body.charCodeAt(start + 5);
    if (nextChar !== 32 && nextChar !== 9 && nextChar !== 10 && nextChar !== 13) {
      pos = start + 5;
      continue;
    }
    const end = body.indexOf(">", start + 5);
    if (end < 0) {
      break;
    }
    const tag = body.slice(start, end + 1);
    const name = (readXmlTagAttr(tag, "name") ?? "").trim();
    const rawItemId = (readXmlTagAttr(tag, "itemId") ?? "").trim();
    if (isSquireEquipmentSlotName(name) && /^[1-9]\d*$/.test(rawItemId)) {
      const itemId = Number(rawItemId);
      if (Number.isSafeInteger(itemId) && itemId > 0) {
        out.push({ name, itemId });
      }
    }
    pos = end + 1;
  }
  return out;
}

function xmlHasAllocatedNode(xml: string, nodeId: number): boolean {
  const target = String(nodeId);
  let pos = 0;
  while (pos < xml.length) {
    const start = xml.indexOf("<Spec", pos);
    if (start < 0) {
      break;
    }
    const end = xml.indexOf(">", start + 5);
    if (end < 0) {
      break;
    }
    const nodes = readXmlTagAttr(xml.slice(start, end + 1), "nodes");
    if (nodes?.split(",").some((n) => n.trim() === target)) {
      return true;
    }
    pos = end + 1;
  }
  return false;
}

/**
 * Linear-time inspection of PoB2 build XML for Knight Summon Squire signals and `[Squire]`
 * `<ItemSet>` 6-slot bindings. Shared by importers (`poe_ninja`) and `analyzer` fallback.
 */
export function parseSquireSignalsFromXml(xml: string): ParsedXmlSquireSignals {
  const hasAscendancyNode = xmlHasAllocatedNode(xml, SQUIRE_ASCENDANCY_NODE_ID);
  const xmlLow = xml.toLowerCase();
  const hasSquireSkill =
    xmlLow.includes('skillid="squirecompanionplayer"') ||
    xmlLow.includes("skillid='squirecompanionplayer'") ||
    xmlLow.includes('namespec="summon squire"') ||
    xmlLow.includes("namespec='summon squire'") ||
    xmlLow.includes("skillgemascendancysquirecompanion") ||
    xmlLow.includes("skillgemsquirecompanion");

  let activeItemSetId: number | string | null = null;
  const itemsStart = xml.indexOf("<Items");
  if (itemsStart >= 0) {
    const itemsEnd = xml.indexOf(">", itemsStart + 6);
    if (itemsEnd > itemsStart) {
      const activeRaw = readXmlTagAttr(xml.slice(itemsStart, itemsEnd + 1), "activeItemSet");
      if (activeRaw !== undefined && activeRaw.trim().length > 0) {
        activeItemSetId = parseItemSetIdValue(activeRaw);
      }
    }
  }

  const itemSets: ParsedXmlSquireItemSet[] = [];
  let pos = 0;
  while (pos < xml.length) {
    const start = xml.indexOf("<ItemSet", pos);
    if (start < 0) {
      break;
    }
    const nextChar = xml.charCodeAt(start + 8);
    if (
      nextChar !== 32 &&
      nextChar !== 9 &&
      nextChar !== 10 &&
      nextChar !== 13 &&
      nextChar !== 62
    ) {
      pos = start + 8;
      continue;
    }
    const openEnd = xml.indexOf(">", start + 8);
    if (openEnd < 0) {
      break;
    }
    const openTag = xml.slice(start, openEnd + 1);
    const selfClosing = openTag.endsWith("/>");
    const closeIdx = selfClosing ? openEnd : xml.indexOf("</ItemSet>", openEnd + 1);
    if (closeIdx < 0) {
      break;
    }
    const id = parseItemSetIdValue(readXmlTagAttr(openTag, "id"));
    const title = (readXmlTagAttr(openTag, "title") ?? "").trim();
    const body = selfClosing ? "" : xml.slice(openEnd + 1, closeIdx);
    const slots = isSquireItemSetTitle(title) ? parseXmlSquireSlots(body) : [];
    itemSets.push({ id, title, slots });
    pos = selfClosing ? openEnd + 1 : closeIdx + 10;
  }

  const hasSquireItemSet = itemSets.some((s) => isSquireItemSetTitle(s.title));
  return {
    hasAscendancyNode,
    hasSquireSkill,
    hasSquireItemSet,
    activeItemSetId,
    itemSets,
  };
}
