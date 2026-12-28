// SPDX-License-Identifier: GPL-3.0-only
import type { SquireEquipmentSlotName } from "@pob4agents/schema";
import {
  isSquireEquipmentSlotName,
  isSquireItemSetTitle,
  isSquireSkillGemIdentity,
  SQUIRE_ASCENDANCY_NODE_ID,
} from "./squire.js";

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

function extractXmlElementBody(
  xml: string,
  tagName: string,
): { readonly openTag: string; readonly body: string } | null {
  const needle = `<${tagName}`;
  let pos = 0;
  while (pos < xml.length) {
    const start = xml.indexOf(needle, pos);
    if (start < 0) {
      return null;
    }
    const nextChar = xml.charCodeAt(start + needle.length);
    if (
      nextChar !== 32 &&
      nextChar !== 9 &&
      nextChar !== 10 &&
      nextChar !== 13 &&
      nextChar !== 62 &&
      nextChar !== 47
    ) {
      pos = start + needle.length;
      continue;
    }
    const openEnd = xml.indexOf(">", start + needle.length);
    if (openEnd < 0) {
      return null;
    }
    const openTag = xml.slice(start, openEnd + 1);
    if (openTag.endsWith("/>")) {
      return { openTag, body: "" };
    }
    const closeTag = `</${tagName}>`;
    const closeIdx = xml.indexOf(closeTag, openEnd + 1);
    if (closeIdx < 0) {
      return null;
    }
    return { openTag, body: xml.slice(openEnd + 1, closeIdx) };
  }
  return null;
}

function xmlHasAllocatedNode(xml: string, nodeId: number): boolean {
  const treeBlock = extractXmlElementBody(xml, "Tree");
  if (treeBlock === null) {
    return false;
  }
  const activeSpecRaw = (readXmlTagAttr(treeBlock.openTag, "activeSpec") ?? "").trim();
  const activeSpecIdx = /^[1-9]\d*$/.test(activeSpecRaw) ? Number(activeSpecRaw) : 1;
  const target = String(nodeId);
  const body = treeBlock.body;
  let pos = 0;
  let specIdx = 0;
  while (pos < body.length) {
    const start = body.indexOf("<Spec", pos);
    if (start < 0) {
      break;
    }
    const nextChar = body.charCodeAt(start + 5);
    if (
      nextChar !== 32 &&
      nextChar !== 9 &&
      nextChar !== 10 &&
      nextChar !== 13 &&
      nextChar !== 62 &&
      nextChar !== 47
    ) {
      pos = start + 5;
      continue;
    }
    const end = body.indexOf(">", start + 5);
    if (end < 0) {
      break;
    }
    specIdx += 1;
    if (specIdx === activeSpecIdx) {
      const nodes = readXmlTagAttr(body.slice(start, end + 1), "nodes");
      return nodes?.split(",").some((n) => n.trim() === target) === true;
    }
    pos = end + 1;
  }
  return false;
}

function xmlHasSquireGemInSkills(xml: string): boolean {
  const skillsBlock = extractXmlElementBody(xml, "Skills");
  if (skillsBlock === null) {
    return false;
  }
  const activeSkillSetRaw = (readXmlTagAttr(skillsBlock.openTag, "activeSkillSet") ?? "").trim();
  let scanBody = skillsBlock.body;

  if (scanBody.includes("<SkillSet")) {
    let pos = 0;
    let firstBody: string | null = null;
    let matchedBody: string | null = null;
    while (pos < scanBody.length) {
      const start = scanBody.indexOf("<SkillSet", pos);
      if (start < 0) {
        break;
      }
      const openEnd = scanBody.indexOf(">", start + 9);
      if (openEnd < 0) {
        break;
      }
      const openTag = scanBody.slice(start, openEnd + 1);
      const selfClosing = openTag.endsWith("/>");
      const closeIdx = selfClosing ? openEnd : scanBody.indexOf("</SkillSet>", openEnd + 1);
      if (closeIdx < 0) {
        break;
      }
      const setBody = selfClosing ? "" : scanBody.slice(openEnd + 1, closeIdx);
      if (firstBody === null) {
        firstBody = setBody;
      }
      const setId = (readXmlTagAttr(openTag, "id") ?? "").trim();
      if (activeSkillSetRaw.length > 0 && setId === activeSkillSetRaw) {
        matchedBody = setBody;
        break;
      }
      pos = selfClosing ? openEnd + 1 : closeIdx + 11;
    }
    scanBody = matchedBody ?? firstBody ?? "";
  }

  let pos = 0;
  while (pos < scanBody.length) {
    const start = scanBody.indexOf("<Gem", pos);
    if (start < 0) {
      break;
    }
    const nextChar = scanBody.charCodeAt(start + 4);
    if (nextChar !== 32 && nextChar !== 9 && nextChar !== 10 && nextChar !== 13) {
      pos = start + 4;
      continue;
    }
    const end = scanBody.indexOf(">", start + 4);
    if (end < 0) {
      break;
    }
    const tag = scanBody.slice(start, end + 1);
    if (
      isSquireSkillGemIdentity({
        skillId: readXmlTagAttr(tag, "skillId"),
        gemId: readXmlTagAttr(tag, "gemId"),
        nameSpec: readXmlTagAttr(tag, "nameSpec"),
        name: readXmlTagAttr(tag, "name"),
      })
    ) {
      return true;
    }
    pos = end + 1;
  }
  return false;
}

/**
 * Linear-time inspection of PoB2 build XML for Knight Summon Squire signals and `[Squire]`
 * `<ItemSet>` 6-slot bindings. Strictly scopes scans to `<Tree>` (active `<Spec>`), `<Skills>`
 * (active `<SkillSet>`), and `<Items>` so `<Notes>` or `<Item>` text cannot cause false positives.
 */
export function parseSquireSignalsFromXml(xml: string): ParsedXmlSquireSignals {
  const hasAscendancyNode = xmlHasAllocatedNode(xml, SQUIRE_ASCENDANCY_NODE_ID);
  const hasSquireSkill = xmlHasSquireGemInSkills(xml);

  const itemsBlock = extractXmlElementBody(xml, "Items");
  let activeItemSetId: number | string | null = null;
  const itemSets: ParsedXmlSquireItemSet[] = [];
  if (itemsBlock !== null) {
    const activeRaw = readXmlTagAttr(itemsBlock.openTag, "activeItemSet");
    if (activeRaw !== undefined && activeRaw.trim().length > 0) {
      activeItemSetId = parseItemSetIdValue(activeRaw);
    }
    const body = itemsBlock.body;
    let pos = 0;
    while (pos < body.length) {
      const start = body.indexOf("<ItemSet", pos);
      if (start < 0) {
        break;
      }
      const nextChar = body.charCodeAt(start + 8);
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
      const openEnd = body.indexOf(">", start + 8);
      if (openEnd < 0) {
        break;
      }
      const openTag = body.slice(start, openEnd + 1);
      const selfClosing = openTag.endsWith("/>");
      const closeIdx = selfClosing ? openEnd : body.indexOf("</ItemSet>", openEnd + 1);
      if (closeIdx < 0) {
        break;
      }
      const id = parseItemSetIdValue(readXmlTagAttr(openTag, "id"));
      const title = (readXmlTagAttr(openTag, "title") ?? "").trim();
      const setBody = selfClosing ? "" : body.slice(openEnd + 1, closeIdx);
      const slots = isSquireItemSetTitle(title) ? parseXmlSquireSlots(setBody) : [];
      itemSets.push({ id, title, slots });
      pos = selfClosing ? openEnd + 1 : closeIdx + 10;
    }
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

export function hasSquireBuildSignal(xml: string): boolean {
  const sig = parseSquireSignalsFromXml(xml);
  return sig.hasAscendancyNode || sig.hasSquireSkill || sig.hasSquireItemSet;
}
