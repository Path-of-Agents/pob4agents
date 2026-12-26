// SPDX-License-Identifier: GPL-3.0-only
import { decodeXmlEntities, escapeXmlText } from "@pob4agents/build-import";
import { removeTagWithIndentLine } from "./xml_spec_helpers.js";
import {
  findFirstXmlTag,
  findXmlOpenTagEnd,
  findXmlTagBlocks,
  parseIntCsvSet,
  parseXmlAttributes,
  removeTagAttribute,
  setTagAttribute,
  type XmlTagBlock,
} from "./xml_utils.js";

const JEWEL_SLOT_RE = /^Jewel\s+(\d+)$/i;
export const SKILL_ITEM_SOURCE_RE = /^Item:(\d+):(.*)$/;
const GRANTS_SKILL_RE = /(?:\bGrants Skill:|赋予技能\s*[:：]|賦予技能\s*[:：])/i;
const ITEM_META_LINE_RE =
  /^(?:Rarity|稀有度|Unique ID|Item Level|Quality|Sockets|LevelReq|Implicits|Variant|Selected Variant|Crafted|Prefix|Suffix|Radius|Limited to|----)/i;

export interface ParsedItemMeta {
  readonly id: number;
  readonly name: string;
  readonly grantsSkill: boolean;
}

export interface ParsedItemCatalog {
  readonly itemsById: ReadonlyMap<number, ParsedItemMeta>;
  readonly slotItemByName: ReadonlyMap<string, number>;
  readonly socketItemByNodeId: ReadonlyMap<number, number>;
}

export function parsePositiveInt(raw: string | undefined): number {
  const trimmed = raw?.trim() ?? "";
  return /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : 0;
}

function extractItemDisplayName(rawItemText: string): string {
  const lines = rawItemText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const headerLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith("Rarity:")) continue;
    if (ITEM_META_LINE_RE.test(line)) break;
    headerLines.push(line);
    if (headerLines.length >= 2) break;
  }
  return decodeXmlEntities(headerLines.join(", "));
}

export function parseItemCatalogFromXml(xml: string): ParsedItemCatalog {
  const itemsById = new Map<number, ParsedItemMeta>();
  const slotItemByName = new Map<string, number>();
  const socketItemByNodeId = new Map<number, number>();

  const itemsBlock = findFirstXmlTag(xml, "Items");
  if (itemsBlock !== null) {
    for (const itemBlock of findXmlTagBlocks(itemsBlock.inner, "Item")) {
      const id = parsePositiveInt(parseXmlAttributes(itemBlock.header).id);
      if (id <= 0) continue;
      itemsById.set(id, {
        id,
        name: extractItemDisplayName(itemBlock.inner),
        grantsSkill: GRANTS_SKILL_RE.test(itemBlock.inner),
      });
    }

    const applySlotBlock = (slotBlock: XmlTagBlock): void => {
      const sAttrs = parseXmlAttributes(slotBlock.header);
      const slotName = decodeXmlEntities(sAttrs.name ?? "").trim();
      const itemId = parsePositiveInt(sAttrs.itemId);
      if (slotName.length === 0 || itemId <= 0 || !itemsById.has(itemId)) return;
      slotItemByName.set(slotName, itemId);
      const jewelMatch = JEWEL_SLOT_RE.exec(slotName);
      if (jewelMatch?.[1] !== undefined) {
        socketItemByNodeId.set(Number.parseInt(jewelMatch[1], 10), itemId);
      }
    };

    const itemSets = findXmlTagBlocks(itemsBlock.inner, "ItemSet");
    for (const slotBlock of findXmlTagBlocks(itemsBlock.inner, "Slot")) {
      const insideItemSet = itemSets.some(
        (set) => slotBlock.start >= set.start && slotBlock.end <= set.end,
      );
      if (!insideItemSet) {
        applySlotBlock(slotBlock);
      }
    }
    if (itemSets.length > 0) {
      const activeSetId = (parseXmlAttributes(itemsBlock.header).activeItemSet ?? "1").trim();
      const chosenSet =
        itemSets.find((s) => (parseXmlAttributes(s.header).id ?? "").trim() === activeSetId) ??
        itemSets[0];
      if (chosenSet !== undefined) {
        for (const slotBlock of findXmlTagBlocks(chosenSet.inner, "Slot")) {
          applySlotBlock(slotBlock);
        }
      }
    }
  }

  const treeBlock = findFirstXmlTag(xml, "Tree");
  if (treeBlock !== null) {
    const specs = findXmlTagBlocks(treeBlock.inner, "Spec");
    if (specs.length > 0) {
      const activeIdx = parsePositiveInt(parseXmlAttributes(treeBlock.header).activeSpec) || 1;
      const chosen = activeIdx >= 1 && activeIdx <= specs.length ? specs[activeIdx - 1] : specs[0];
      if (chosen !== undefined) {
        for (const sc of findXmlTagBlocks(chosen.inner, "Sockets")) {
          if (sc.selfClosing) continue;
          for (const sock of findXmlTagBlocks(sc.inner, "Socket")) {
            const attrs = parseXmlAttributes(sock.header);
            const nodeId = parsePositiveInt(attrs.nodeId);
            if (nodeId <= 0) continue;
            const itemId = parsePositiveInt(attrs.itemId);
            if (itemId > 0 && itemsById.has(itemId)) {
              socketItemByNodeId.set(nodeId, itemId);
            } else if (attrs.itemId !== undefined && itemId === 0) {
              socketItemByNodeId.delete(nodeId);
            }
          }
        }
      }
    }
  }

  return { itemsById, slotItemByName, socketItemByNodeId };
}

function collectSpecAllocatedNodes(spec: XmlTagBlock): Set<number> {
  const nodes = parseIntCsvSet(parseXmlAttributes(spec.header).nodes);
  if (!spec.selfClosing) {
    for (const wsTag of ["WeaponSet1", "WeaponSet2", "WeaponSet3"] as const) {
      const ws = findFirstXmlTag(spec.inner, wsTag);
      if (ws !== null) {
        for (const n of parseIntCsvSet(parseXmlAttributes(ws.header).nodes)) {
          nodes.add(n);
        }
      }
    }
  }
  return nodes;
}

function formatMissingSocketLines(
  entries: readonly (readonly [number, number])[],
  indent = "\t\t\t\t",
): string {
  return entries
    .map(([nodeId, itemId]) => `${indent}<Socket nodeId="${nodeId}" itemId="${itemId}"/>`)
    .join("\n");
}

export function reconcileTreeSockets(
  xml: string,
  targetSocketItemByNodeId: ReadonlyMap<number, number>,
): string {
  const treeBlock = findFirstXmlTag(xml, "Tree");
  if (treeBlock === null || treeBlock.selfClosing) {
    return xml;
  }
  let treeInner = treeBlock.inner;
  const specs = findXmlTagBlocks(treeInner, "Spec");
  for (let si = specs.length - 1; si >= 0; si -= 1) {
    const spec = specs[si];
    if (spec === undefined) continue;
    const specNodes = collectSpecAllocatedNodes(spec);
    const desiredForSpec: Array<readonly [number, number]> = [];
    for (const [nodeId, itemId] of targetSocketItemByNodeId.entries()) {
      if (specNodes.has(nodeId)) {
        desiredForSpec.push([nodeId, itemId]);
      }
    }
    desiredForSpec.sort((a, b) => a[0] - b[0]);

    if (spec.selfClosing) {
      if (desiredForSpec.length > 0) {
        const pairedOpen = `${spec.full.slice(0, -2)}>`;
        const rebuiltSpec = `${pairedOpen}\n\t\t\t<Sockets>\n${formatMissingSocketLines(desiredForSpec)}\n\t\t\t</Sockets>\n\t\t</Spec>`;
        treeInner = `${treeInner.slice(0, spec.start)}${rebuiltSpec}${treeInner.slice(spec.end)}`;
      }
      continue;
    }

    let specInner = spec.inner;
    const sockBlocks = findXmlTagBlocks(specInner, "Sockets");
    let specChanged = false;
    const seenNodeIds = new Set<number>();

    for (let bi = sockBlocks.length - 1; bi >= 0; bi -= 1) {
      const sc = sockBlocks[bi];
      if (sc === undefined) continue;
      if (sc.selfClosing) {
        const toInsert = desiredForSpec.filter(([nid]) => !seenNodeIds.has(nid));
        if (toInsert.length > 0) {
          for (const [nid] of toInsert) seenNodeIds.add(nid);
          const pairedOpen = `${sc.full.slice(0, -2)}>`;
          const rebuiltSc = `${pairedOpen}\n${formatMissingSocketLines(toInsert)}\n\t\t\t</Sockets>`;
          specInner = `${specInner.slice(0, sc.start)}${rebuiltSc}${specInner.slice(sc.end)}`;
          specChanged = true;
        }
        continue;
      }
      let scInner = sc.inner;
      const sockets = findXmlTagBlocks(scInner, "Socket");
      let scChanged = false;
      for (let ki = sockets.length - 1; ki >= 0; ki -= 1) {
        const sock = sockets[ki];
        if (sock === undefined) continue;
        const attrs = parseXmlAttributes(sock.header);
        const nodeId = parsePositiveInt(attrs.nodeId);
        const curItemId = parsePositiveInt(attrs.itemId);
        if (nodeId <= 0) continue;
        seenNodeIds.add(nodeId);
        const mapped = targetSocketItemByNodeId.get(nodeId);
        if (mapped !== undefined) {
          if (mapped !== curItemId) {
            const openEnd = findXmlOpenTagEnd(sock.full);
            const newOpen = setTagAttribute(sock.full.slice(0, openEnd), "itemId", String(mapped));
            const rebuilt = sock.selfClosing ? newOpen : `${newOpen}${sock.inner}</Socket>`;
            scInner = `${scInner.slice(0, sock.start)}${rebuilt}${scInner.slice(sock.end)}`;
            scChanged = true;
          }
        } else if (curItemId > 0) {
          scInner = removeTagWithIndentLine(scInner, sock.start, sock.end);
          scChanged = true;
        }
      }
      if (bi === 0) {
        const missing = desiredForSpec.filter(([nid]) => !seenNodeIds.has(nid));
        if (missing.length > 0) {
          for (const [nid] of missing) seenNodeIds.add(nid);
          const pad = scInner.endsWith("\n") ? "" : "\n";
          scInner = `${scInner}${pad}${formatMissingSocketLines(missing)}\n\t\t\t`;
          scChanged = true;
        }
      }
      if (scChanged) {
        const openEnd = findXmlOpenTagEnd(sc.full);
        const rebuiltSc = `${sc.full.slice(0, openEnd)}${scInner}</Sockets>`;
        specInner = `${specInner.slice(0, sc.start)}${rebuiltSc}${specInner.slice(sc.end)}`;
        specChanged = true;
      }
    }
    if (sockBlocks.length === 0 && desiredForSpec.length > 0) {
      const pad = specInner.endsWith("\n") ? "" : "\n";
      specInner = `${specInner}${pad}\t\t\t<Sockets>\n${formatMissingSocketLines(desiredForSpec)}\n\t\t\t</Sockets>\n\t\t`;
      specChanged = true;
    }
    if (specChanged) {
      const openEnd = findXmlOpenTagEnd(spec.full);
      const rebuiltSpec = `${spec.full.slice(0, openEnd)}${specInner}</Spec>`;
      treeInner = `${treeInner.slice(0, spec.start)}${rebuiltSpec}${treeInner.slice(spec.end)}`;
    }
  }
  if (treeInner === treeBlock.inner) {
    return xml;
  }
  const treeOpenEnd = findXmlOpenTagEnd(treeBlock.full);
  const rebuiltTree = `${treeBlock.full.slice(0, treeOpenEnd)}${treeInner}</Tree>`;
  return `${xml.slice(0, treeBlock.start)}${rebuiltTree}${xml.slice(treeBlock.end)}`;
}

export function reconcileSkillItemSources(xml: string, refItems: ParsedItemCatalog): string {
  const skillsBlock = findFirstXmlTag(xml, "Skills");
  if (skillsBlock === null || skillsBlock.selfClosing) {
    return xml;
  }
  let skillsInner = skillsBlock.inner;
  const groups = findXmlTagBlocks(skillsInner, "Skill");
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const grp = groups[i];
    if (grp === undefined) continue;
    const attrs = parseXmlAttributes(grp.header);
    const rawSource = attrs.source !== undefined ? decodeXmlEntities(attrs.source) : undefined;
    if (rawSource === undefined) continue;
    const match = SKILL_ITEM_SOURCE_RE.exec(rawSource);
    if (match === null) continue;
    const oldItemName = (match[2] ?? "").trim();
    const slotName = attrs.slot !== undefined ? decodeXmlEntities(attrs.slot).trim() : "";
    const refItemId = slotName.length > 0 ? refItems.slotItemByName.get(slotName) : undefined;
    const refItem = refItemId !== undefined ? refItems.itemsById.get(refItemId) : undefined;
    const openEnd = findXmlOpenTagEnd(grp.full);
    const origOpen = grp.full.slice(0, openEnd);
    let newOpen: string;
    if (
      refItem !== undefined &&
      (refItem.grantsSkill || (oldItemName.length > 0 && refItem.name === oldItemName))
    ) {
      const nextSource = `Item:${refItem.id}:${refItem.name}`;
      newOpen = setTagAttribute(origOpen, "source", escapeXmlText(nextSource));
    } else {
      newOpen = removeTagAttribute(origOpen, "source");
    }
    if (newOpen !== origOpen) {
      const rebuilt = grp.selfClosing ? newOpen : `${newOpen}${grp.inner}</Skill>`;
      skillsInner = `${skillsInner.slice(0, grp.start)}${rebuilt}${skillsInner.slice(grp.end)}`;
    }
  }
  if (skillsInner === skillsBlock.inner) {
    return xml;
  }
  const skillsOpenEnd = findXmlOpenTagEnd(skillsBlock.full);
  const rebuiltSkills = `${skillsBlock.full.slice(0, skillsOpenEnd)}${skillsInner}</Skills>`;
  return `${xml.slice(0, skillsBlock.start)}${rebuiltSkills}${xml.slice(skillsBlock.end)}`;
}
