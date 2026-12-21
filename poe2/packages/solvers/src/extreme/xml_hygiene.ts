// SPDX-License-Identifier: GPL-3.0-only
import type { ExtremeCloneRemovalDelta, ExtremeInjectAllocateSpec } from "@pob4agents/schema";
import { extractBlueflameConversionPctLinear, PRESERVED_RAW_TAG_CHECKS } from "./rules.js";

export interface ParsedXmlHygieneSummary {
  readonly cloneGroupsDetected: readonly ExtremeCloneRemovalDelta[];
  readonly cleanedXml: string;
  readonly customModifierBlocks: readonly string[];
  readonly missingUniqueMetadata: ReadonlyArray<{
    readonly slot: string;
    readonly itemName: string;
    readonly missingField: string;
  }>;
  readonly preservedRawTags: readonly string[];
  readonly verisiumAnvilAlerts: readonly string[];
  readonly hasRunicWard: boolean;
  readonly hasUhtredsChalice: boolean;
  readonly hasKalandrasTouch: boolean;
  readonly blueflameConversionPct: number | null;
}

interface ParsedSkillXmlBlock {
  readonly start: number;
  readonly end: number;
  readonly groupIndex: number;
  readonly attrs: string;
  readonly body: string;
  readonly label: string;
  readonly hasSlotOrSource: boolean;
  readonly isRemovedFlag: boolean;
  readonly isSupportsSuffix: boolean;
  readonly gemSignature: string;
}

interface ParsedItemXmlBlock {
  readonly start: number;
  readonly end: number;
  readonly openTag: string;
  readonly attrs: string;
  readonly body: string;
  readonly closeTag: string;
  readonly id: string;
}

function isXmlTagBoundary(code: number): boolean {
  return (
    Number.isNaN(code) ||
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 62 ||
    code === 47
  );
}

function readXmlAttrSimple(attrs: string, attrName: string): string {
  const needle = `${attrName.toLowerCase()}="`;
  const low = attrs.toLowerCase();
  const idx = low.indexOf(needle);
  if (idx < 0) {
    return "";
  }
  const valStart = idx + needle.length;
  const valEnd = attrs.indexOf('"', valStart);
  return valEnd > valStart ? attrs.slice(valStart, valEnd) : "";
}

/**
 * Pure linear O(n) opening-tag attribute scanner (zero regex backtracking).
 */
export function scanOpeningTagAttrsLinear(xml: string, tagName: string): readonly string[] {
  const results: string[] = [];
  const low = xml.toLowerCase();
  const needle = `<${tagName.toLowerCase()}`;
  const needleLen = needle.length;
  let cursor = 0;
  while (cursor < low.length) {
    const openIdx = low.indexOf(needle, cursor);
    if (openIdx < 0) {
      break;
    }
    if (!isXmlTagBoundary(low.charCodeAt(openIdx + needleLen))) {
      cursor = openIdx + needleLen;
      continue;
    }
    const gtIdx = xml.indexOf(">", openIdx + needleLen);
    if (gtIdx < 0) {
      break;
    }
    const rawEnd = xml.charCodeAt(gtIdx - 1) === 47 ? gtIdx - 1 : gtIdx;
    results.push(xml.slice(openIdx + needleLen, rawEnd));
    cursor = gtIdx + 1;
  }
  return results;
}

/**
 * Pure linear O(n) `<Item ...>...</Item>` block scanner (zero regex backtracking).
 */
function scanItemBlocksLinear(xml: string): readonly ParsedItemXmlBlock[] {
  const blocks: ParsedItemXmlBlock[] = [];
  const low = xml.toLowerCase();
  const openNeedle = "<item";
  const closeNeedle = "</item>";
  let cursor = 0;
  while (cursor < low.length) {
    const openIdx = low.indexOf(openNeedle, cursor);
    if (openIdx < 0) {
      break;
    }
    if (!isXmlTagBoundary(low.charCodeAt(openIdx + openNeedle.length))) {
      cursor = openIdx + openNeedle.length;
      continue;
    }
    const gtIdx = xml.indexOf(">", openIdx + openNeedle.length);
    if (gtIdx < 0) {
      break;
    }
    if (xml.charCodeAt(gtIdx - 1) === 47) {
      cursor = gtIdx + 1;
      continue;
    }
    const closeIdx = low.indexOf(closeNeedle, gtIdx + 1);
    if (closeIdx < 0) {
      break;
    }
    const attrs = xml.slice(openIdx + openNeedle.length, gtIdx);
    const end = closeIdx + closeNeedle.length;
    blocks.push({
      start: openIdx,
      end,
      openTag: xml.slice(openIdx, gtIdx + 1),
      attrs,
      body: xml.slice(gtIdx + 1, closeIdx),
      closeTag: xml.slice(closeIdx, end),
      id: readXmlAttrSimple(attrs, "id").trim(),
    });
    cursor = end;
  }
  return blocks;
}

function extractGemSignatureLinear(body: string): string {
  const names: string[] = [];
  const low = body.toLowerCase();
  let cursor = 0;
  while (cursor < low.length) {
    const idx = low.indexOf('namespec="', cursor);
    if (idx < 0) {
      break;
    }
    const valStart = idx + 'namespec="'.length;
    const valEnd = body.indexOf('"', valStart);
    if (valEnd < 0) {
      break;
    }
    const nm = body.slice(valStart, valEnd).trim().toLowerCase();
    if (nm.length > 0) {
      names.push(nm);
    }
    cursor = valEnd + 1;
  }
  names.sort();
  return names.join("|");
}

function scanSkillBlocksLinear(xml: string): ParsedSkillXmlBlock[] {
  const blocks: ParsedSkillXmlBlock[] = [];
  const low = xml.toLowerCase();
  let cursor = 0;
  let groupIndex = 0;
  while (cursor < low.length) {
    const openIdx = low.indexOf("<skill", cursor);
    if (openIdx < 0) {
      break;
    }
    const afterTag = low.charCodeAt(openIdx + 6);
    if (
      afterTag !== 32 &&
      afterTag !== 9 &&
      afterTag !== 10 &&
      afterTag !== 13 &&
      afterTag !== 62
    ) {
      cursor = openIdx + 6;
      continue;
    }
    const gtIdx = xml.indexOf(">", openIdx + 6);
    if (gtIdx < 0) {
      break;
    }
    if (xml.charCodeAt(gtIdx - 1) === 47) {
      cursor = gtIdx + 1;
      continue;
    }
    const closeIdx = low.indexOf("</skill>", gtIdx + 1);
    if (closeIdx < 0) {
      break;
    }
    groupIndex += 1;
    const attrs = xml.slice(openIdx + 6, gtIdx);
    const body = xml.slice(gtIdx + 1, closeIdx);
    const label = readXmlAttrSimple(attrs, "label") || `Group #${groupIndex}`;
    const slotAttr = readXmlAttrSimple(attrs, "slot").trim();
    const sourceAttr = readXmlAttrSimple(attrs, "source").trim();
    const removedAttr = readXmlAttrSimple(attrs, "removed").trim().toLowerCase();
    blocks.push({
      start: openIdx,
      end: closeIdx + "</skill>".length,
      groupIndex,
      attrs,
      body,
      label,
      hasSlotOrSource: slotAttr.length > 0 || sourceAttr.length > 0,
      isRemovedFlag: removedAttr === "true",
      isSupportsSuffix: label.trim().toLowerCase().endsWith("(supports)"),
      gemSignature: extractGemSignatureLinear(body),
    });
    cursor = closeIdx + "</skill>".length;
  }
  return blocks;
}

/**
 * Strip ONLY true synthetic clone skill groups:
 * - `removed="true"` groups, OR
 * - Orphan `*(Supports)` groups with NO legitimate `slot=` / `source=` (Item:/Tree:) binding
 *   that duplicate another active group's gem set or carry synthetic clone markers.
 * Legal item/tree-granted companion groups (e.g. `slot="Weapon 1" label="Gemini Surge (Supports)"`)
 * are strictly preserved!
 */
export function detectAndStripCloneSkillGroups(xml: string): {
  readonly cleanedXml: string;
  readonly detected: readonly ExtremeCloneRemovalDelta[];
} {
  const blocks = scanSkillBlocksLinear(xml);
  if (blocks.length === 0) {
    return { cleanedXml: xml, detected: [] };
  }

  const activeNonOrphanSignatures = new Set<string>();
  const activeNonOrphanBaseLabels = new Set<string>();
  for (const blk of blocks) {
    if (!blk.isRemovedFlag && !blk.isSupportsSuffix) {
      if (blk.gemSignature.length > 0) {
        activeNonOrphanSignatures.add(blk.gemSignature);
      }
      activeNonOrphanBaseLabels.add(blk.label.trim().toLowerCase());
    }
  }

  const detected: ExtremeCloneRemovalDelta[] = [];
  const toRemove: ParsedSkillXmlBlock[] = [];
  for (const blk of blocks) {
    if (blk.isRemovedFlag) {
      toRemove.push(blk);
      const hasGemHint = `${blk.label} ${blk.body}`.toLowerCase().includes("gem enthusiast");
      detected.push({
        groupIndex: blk.groupIndex,
        label: blk.label,
        reason: "removed_flag",
        ...(hasGemHint
          ? {
              suspectedFalseActivation:
                "Gem Enthusiast (inflated support gem count via removed group)",
            }
          : {}),
      });
      continue;
    }
    if (!blk.isSupportsSuffix || blk.hasSlotOrSource) {
      continue;
    }
    const baseLabel = blk.label.trim().slice(0, -"(supports)".length).trim().toLowerCase();
    const duplicatesActiveGems =
      blk.gemSignature.length > 0 && activeNonOrphanSignatures.has(blk.gemSignature);
    const duplicatesActiveLabel = baseLabel.length > 0 && activeNonOrphanBaseLabels.has(baseLabel);
    const hasGemEnthusiast = `${blk.label} ${blk.body}`.toLowerCase().includes("gem enthusiast");
    if (duplicatesActiveGems || duplicatesActiveLabel || hasGemEnthusiast) {
      toRemove.push(blk);
      detected.push({
        groupIndex: blk.groupIndex,
        label: blk.label,
        reason: "synthetic_supports_clone",
        ...(hasGemEnthusiast || duplicatesActiveGems
          ? {
              suspectedFalseActivation:
                "Gem Enthusiast (inflated support gem count via clone group)",
            }
          : {}),
      });
    }
  }

  if (toRemove.length === 0) {
    return { cleanedXml: xml, detected: [] };
  }

  let out = "";
  let pos = 0;
  for (const blk of toRemove) {
    out += xml.slice(pos, blk.start);
    pos = blk.end;
  }
  out += xml.slice(pos);
  return { cleanedXml: out, detected };
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Pure linear XML helper to append a support `<Gem .../>` inside a specific 1-based `<Skill>` group.
 */
export function insertSupportGemIntoSkillGroupXml(
  xml: string,
  groupIndex: number,
  gem: {
    readonly nameSpec: string;
    readonly gemId?: string | undefined;
    readonly skillId?: string | undefined;
    readonly level?: number | undefined;
    readonly quality?: number | undefined;
  },
): { readonly xml: string; readonly inserted: boolean } {
  const blocks = scanSkillBlocksLinear(xml);
  const target = blocks[groupIndex - 1];
  if (target === undefined) {
    return { xml, inserted: false };
  }
  const needle = `namespec="${gem.nameSpec.trim().toLowerCase()}"`;
  if (target.body.toLowerCase().includes(needle)) {
    return { xml, inserted: false };
  }
  const attrs: string[] = [
    `count="1"`,
    `nameSpec="${escapeXmlAttr(gem.nameSpec.trim())}"`,
    ...(gem.gemId !== undefined && gem.gemId.length > 0
      ? [`gemId="${escapeXmlAttr(gem.gemId)}"`]
      : []),
    ...(gem.skillId !== undefined && gem.skillId.length > 0
      ? [`skillId="${escapeXmlAttr(gem.skillId)}"`]
      : []),
    `level="${Math.trunc(gem.level ?? 20)}"`,
    `quality="${Math.trunc(gem.quality ?? 20)}"`,
    `enabled="true"`,
    `enableGlobal1="true"`,
    `enableGlobal2="true"`,
  ];
  const insertAt = target.end - "</Skill>".length;
  const gemTag = `\n\t\t\t\t<Gem ${attrs.join(" ")}/>\n\t\t\t`;
  return {
    xml: `${xml.slice(0, insertAt)}${gemTag}${xml.slice(insertAt)}`,
    inserted: true,
  };
}

function collectSlotNameToItemIdMap(xml: string): ReadonlyMap<string, string> {
  const slotToItemId = new Map<string, string>();
  for (const attrs of scanOpeningTagAttrsLinear(xml, "slot")) {
    const name = readXmlAttrSimple(attrs, "name").trim().toLowerCase();
    const id = readXmlAttrSimple(attrs, "itemId").trim();
    if (name.length > 0 && id.length > 0 && id !== "0" && !slotToItemId.has(name)) {
      slotToItemId.set(name, id);
    }
  }
  return slotToItemId;
}

function collectItemIdToSlotMap(xml: string): ReadonlyMap<string, string> {
  const itemIdToSlot = new Map<string, string>();
  for (const attrs of scanOpeningTagAttrsLinear(xml, "slot")) {
    const name = readXmlAttrSimple(attrs, "name").trim();
    const id = readXmlAttrSimple(attrs, "itemId").trim();
    if (name.length > 0 && id.length > 0 && id !== "0" && !itemIdToSlot.has(id)) {
      itemIdToSlot.set(id, name);
    }
  }
  return itemIdToSlot;
}

/**
 * Pure linear O(n) injection of `Allocates <Notable>` lines into matching jewel item blocks
 * (zero regex backtracking; used only on isolated `__shadow` XML, never mutating `--target`).
 */
export function applyInjectAllocatesToXml(
  xml: string,
  specs: readonly ExtremeInjectAllocateSpec[],
): { readonly xml: string; readonly appliedCount: number } {
  if (specs.length === 0) {
    return { xml, appliedCount: 0 };
  }
  const slotToItemId = collectSlotNameToItemIdMap(xml);
  const additionsByItemId = new Map<string, string[]>();
  for (const spec of specs) {
    const itemId = slotToItemId.get(spec.slot.trim().toLowerCase());
    if (itemId === undefined) {
      continue;
    }
    const existing = additionsByItemId.get(itemId) ?? [];
    for (const notable of spec.allocates) {
      existing.push(notable);
    }
    additionsByItemId.set(itemId, existing);
  }
  if (additionsByItemId.size === 0) {
    return { xml, appliedCount: 0 };
  }

  const itemBlocks = scanItemBlocksLinear(xml);
  let out = "";
  let pos = 0;
  let appliedCount = 0;
  for (const blk of itemBlocks) {
    const requested = additionsByItemId.get(blk.id);
    if (requested === undefined) {
      continue;
    }
    const existingLow = blk.body.toLowerCase();
    const linesToAdd: string[] = [];
    const seenNew = new Set<string>();
    for (const name of requested) {
      const key = `allocates ${name.toLowerCase()}`;
      if (!existingLow.includes(key) && !seenNew.has(key)) {
        seenNew.add(key);
        linesToAdd.push(`Allocates ${name}`);
      }
    }
    if (linesToAdd.length === 0) {
      continue;
    }
    appliedCount += linesToAdd.length;
    const trimmedEnd = blk.body.endsWith("\n") ? blk.body : `${blk.body}\n`;
    out += xml.slice(pos, blk.start);
    out += `${blk.openTag}${trimmedEnd}${linesToAdd.join("\n")}\n${blk.closeTag}`;
    pos = blk.end;
  }
  if (appliedCount === 0) {
    return { xml, appliedCount: 0 };
  }
  out += xml.slice(pos);
  return { xml: out, appliedCount };
}

/**
 * Pure linear O(n) XML hygiene & metadata audit for Phase P0 (zero `[^>]*` regexes).
 */
export function inspectXmlHygiene(xml: string): ParsedXmlHygieneSummary {
  const cloneRes = detectAndStripCloneSkillGroups(xml);
  const customModifierBlocks: string[] = [];
  for (const attrs of scanOpeningTagAttrsLinear(xml, "input")) {
    if (readXmlAttrSimple(attrs, "name").toLowerCase() !== "custommods") {
      continue;
    }
    const val = readXmlAttrSimple(attrs, "string").trim();
    if (val.length > 0) {
      customModifierBlocks.push(val.slice(0, 200));
    }
  }

  const preservedRawTags: string[] = [];
  for (const check of PRESERVED_RAW_TAG_CHECKS) {
    if (check.pattern.test(xml)) {
      preservedRawTags.push(check.tag);
    }
  }

  const itemIdToSlot = collectItemIdToSlotMap(xml);
  const missingUniqueMetadata: Array<{
    readonly slot: string;
    readonly itemName: string;
    readonly missingField: string;
  }> = [];
  const verisiumAnvilAlerts: string[] = [];
  let hasRunicWard = /\bRunic\s+Ward\b/i.test(xml);
  let hasUhtredsChalice = false;
  let hasKalandrasTouch = false;
  let blueflameConversionPct: number | null = null;

  for (const blk of scanItemBlocksLinear(xml)) {
    const itemId = blk.id;
    const body = blk.body;
    const slot = itemIdToSlot.get(itemId) ?? `Item#${itemId}`;
    const bodyLow = body.toLowerCase();

    if (bodyLow.includes("megalomaniac") && !/\ballocates\s+\S+/i.test(body)) {
      missingUniqueMetadata.push({
        slot,
        itemName: "Megalomaniac",
        missingField: "Allocates (missing notables; pass --inject-allocates)",
      });
    }
    if (bodyLow.includes("uhtred's chalice") || bodyLow.includes("uhtreds chalice")) {
      hasUhtredsChalice = true;
    }
    if (bodyLow.includes("kalandra's touch") || bodyLow.includes("kalandras touch")) {
      hasKalandrasTouch = true;
    }
    if (bodyLow.includes("runic ward")) {
      hasRunicWard = true;
    }
    if (bodyLow.includes("blueflame")) {
      const pct = extractBlueflameConversionPctLinear(body);
      if (pct !== null) {
        blueflameConversionPct = pct;
      }
    }

    const reqLvlMatch = /LevelReq:\s*(\d+)/i.exec(body);
    const reqLvl = reqLvlMatch?.[1] !== undefined ? Number.parseInt(reqLvlMatch[1], 10) : null;
    const isUnique = /Rarity:\s*UNIQUE/i.test(body);
    if (isUnique && reqLvl !== null && reqLvl <= 55 && !bodyLow.includes("runic ward")) {
      const lines = body
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith("Rarity:"));
      const itemTitle = lines[0] ?? slot;
      if (
        !slot.toLowerCase().includes("jewel") &&
        !slot.toLowerCase().includes("flask") &&
        !slot.toLowerCase().includes("charm")
      ) {
        verisiumAnvilAlerts.push(
          `${slot} (${itemTitle}, LevelReq ${reqLvl} <= 55): eligible for Verisium Anvil free Runic Ward upgrade; verify 1.0 Anvil base does not downgrade item mods.`,
        );
      }
    }
  }

  return {
    cloneGroupsDetected: cloneRes.detected,
    cleanedXml: cloneRes.cleanedXml,
    customModifierBlocks,
    missingUniqueMetadata,
    preservedRawTags,
    verisiumAnvilAlerts,
    hasRunicWard,
    hasUhtredsChalice,
    hasKalandrasTouch,
    blueflameConversionPct,
  };
}
