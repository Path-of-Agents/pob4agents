// SPDX-License-Identifier: GPL-3.0-only
import type { SquireEquipmentSlotName } from "@pob4agents/schema";
import { readXmlTagAttr, scanXmlOpenTags, scanXmlTagBlocks } from "../guardrails/xml_tag_scan.js";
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

function readUnescapedAttr(header: string, attrName: string): string | undefined {
  const raw = readXmlTagAttr(header, attrName);
  return raw === undefined ? undefined : unescapeXmlAttrValue(raw);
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
  for (const tag of scanXmlOpenTags(body, "Slot")) {
    const name = (readUnescapedAttr(tag.header, "name") ?? "").trim();
    const rawItemId = (readUnescapedAttr(tag.header, "itemId") ?? "").trim();
    if (isSquireEquipmentSlotName(name) && /^[1-9]\d*$/.test(rawItemId)) {
      const itemId = Number(rawItemId);
      if (Number.isSafeInteger(itemId) && itemId > 0) {
        out.push({ name, itemId });
      }
    }
  }
  return out;
}

function xmlHasAllocatedNode(xml: string, nodeId: number): boolean {
  const treeBlock = scanXmlTagBlocks(xml, "Tree")[0];
  if (treeBlock === undefined) {
    return false;
  }
  const activeSpecRaw = (readUnescapedAttr(treeBlock.header, "activeSpec") ?? "").trim();
  const activeSpecIdx = /^[1-9]\d*$/.test(activeSpecRaw) ? Number(activeSpecRaw) : 1;
  const specs = scanXmlOpenTags(treeBlock.inner, "Spec");
  const activeSpec = specs[activeSpecIdx - 1];
  if (activeSpec === undefined) {
    return false;
  }
  const target = String(nodeId);
  const nodes = readUnescapedAttr(activeSpec.header, "nodes");
  return nodes?.split(",").some((n) => n.trim() === target) === true;
}

function xmlHasSquireGemInSkills(xml: string): boolean {
  const skillsBlock = scanXmlTagBlocks(xml, "Skills")[0];
  if (skillsBlock === undefined) {
    return false;
  }
  const activeSkillSetRaw = (readUnescapedAttr(skillsBlock.header, "activeSkillSet") ?? "").trim();
  let scanBody = skillsBlock.inner;

  const skillSets = scanXmlTagBlocks(scanBody, "SkillSet");
  if (skillSets.length > 0) {
    const matched =
      activeSkillSetRaw.length > 0
        ? skillSets.find(
            (s) => (readUnescapedAttr(s.header, "id") ?? "").trim() === activeSkillSetRaw,
          )
        : undefined;
    scanBody = (matched ?? skillSets[0])?.inner ?? "";
  }

  for (const gemTag of scanXmlOpenTags(scanBody, "Gem")) {
    if (
      isSquireSkillGemIdentity({
        skillId: readUnescapedAttr(gemTag.header, "skillId"),
        gemId: readUnescapedAttr(gemTag.header, "gemId"),
        nameSpec: readUnescapedAttr(gemTag.header, "nameSpec"),
        name: readUnescapedAttr(gemTag.header, "name"),
      })
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Linear-time quote-aware inspection of PoB2 build XML for Knight Summon Squire signals and
 * `[Squire]` `<ItemSet>` 6-slot bindings. Strictly scopes scans to `<Tree>` (active `<Spec>`),
 * `<Skills>` (active `<SkillSet>`), and `<Items>` so `<Notes>` or `<Item>` text cannot cause
 * false positives.
 */
export function parseSquireSignalsFromXml(xml: string): ParsedXmlSquireSignals {
  const hasAscendancyNode = xmlHasAllocatedNode(xml, SQUIRE_ASCENDANCY_NODE_ID);
  const hasSquireSkill = xmlHasSquireGemInSkills(xml);

  const itemsBlock = scanXmlTagBlocks(xml, "Items")[0];
  let activeItemSetId: number | string | null = null;
  const itemSets: ParsedXmlSquireItemSet[] = [];
  if (itemsBlock !== undefined) {
    const activeRaw = readUnescapedAttr(itemsBlock.header, "activeItemSet");
    if (activeRaw !== undefined && activeRaw.trim().length > 0) {
      activeItemSetId = parseItemSetIdValue(activeRaw);
    }
    for (const setBlock of scanXmlTagBlocks(itemsBlock.inner, "ItemSet")) {
      const id = parseItemSetIdValue(readUnescapedAttr(setBlock.header, "id"));
      const title = (readUnescapedAttr(setBlock.header, "title") ?? "").trim();
      const slots = isSquireItemSetTitle(title) ? parseXmlSquireSlots(setBlock.inner) : [];
      itemSets.push({ id, title, slots });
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
