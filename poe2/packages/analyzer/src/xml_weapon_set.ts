// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import {
  findFirstXmlTag,
  findXmlTagBlocks,
  parseIntCsvSet,
  parseXmlAttributes,
  setTagAttribute,
} from "./xml_utils.js";

export type WeaponSetIndex = 1 | 2 | 3;

export interface BuildXmlSpecWeaponSetCounts {
  readonly specIndex: number;
  readonly ws1Count: number;
  readonly ws2Count: number;
  readonly ws3Count: number;
}

export interface BuildXmlWeaponSetSummary {
  readonly activeSpecIndex: number;
  readonly specs: readonly BuildXmlSpecWeaponSetCounts[];
  readonly activeWs1Count: number;
  readonly activeWs2Count: number;
  readonly activeWs3Count: number;
  readonly totalWs3Count: number;
  readonly hasWeaponSet3: boolean;
}

export interface StripWeaponSetXmlResult {
  readonly xml: string;
  readonly changed: boolean;
  readonly weaponSet: WeaponSetIndex;
  readonly removedNodeIds: readonly number[];
  readonly removedAttributeOverrideIds: readonly number[];
  readonly removedSocketNodeIds: readonly number[];
}

export function parseWeaponSetIndex(raw: string, flagName: string): WeaponSetIndex {
  const trimmed = raw.trim();
  if (trimmed === "1") return 1;
  if (trimmed === "2") return 2;
  if (trimmed === "3") return 3;
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Invalid ${flagName} '${echoArg(raw)}' (expected 1, 2, or 3).`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

export function buildPoe2DbWeaponSet3Warning(ws3NodeCount: number): string {
  return (
    `poe2db.tw does not parse <WeaponSet3> (${ws3NodeCount} node(s) detected) and will render WS3 nodes as normal yellow passives; ` +
    "re-run with `pob2 export --share poe2db --drop-weapon-set 3` (or `pob2 tree weapon-set clear 3 --apply`) to export a clean 2-set tree."
  );
}

function parseOrderedIntCsv(raw: string | undefined): number[] {
  if (raw === undefined || raw.trim().length === 0) {
    return [];
  }
  const out: number[] = [];
  for (const m of raw.matchAll(/\d+/g)) {
    const val = Number.parseInt(m[0], 10);
    if (Number.isFinite(val)) {
      out.push(val);
    }
  }
  return out;
}

function readSpecWeaponSetNodeSet(specInner: string, ws: WeaponSetIndex): Set<number> {
  const tag = findFirstXmlTag(specInner, `WeaponSet${ws}`);
  if (tag === null) {
    return new Set();
  }
  return parseIntCsvSet(parseXmlAttributes(tag.header).nodes);
}

export function inspectBuildXmlWeaponSets(xml: string): BuildXmlWeaponSetSummary {
  const empty: BuildXmlWeaponSetSummary = {
    activeSpecIndex: 1,
    specs: [],
    activeWs1Count: 0,
    activeWs2Count: 0,
    activeWs3Count: 0,
    totalWs3Count: 0,
    hasWeaponSet3: false,
  };
  const treeBlock = findFirstXmlTag(xml, "Tree");
  if (treeBlock === null) {
    return empty;
  }
  const specBlocks = findXmlTagBlocks(treeBlock.inner, "Spec");
  if (specBlocks.length === 0) {
    return empty;
  }
  const rawActive = (parseXmlAttributes(treeBlock.header).activeSpec ?? "1").trim();
  const parsedActive = /^\d+$/.test(rawActive) ? Number.parseInt(rawActive, 10) : 1;
  const activeSpecIndex = parsedActive >= 1 && parsedActive <= specBlocks.length ? parsedActive : 1;

  const specs: BuildXmlSpecWeaponSetCounts[] = [];
  let totalWs3Count = 0;
  for (let i = 0; i < specBlocks.length; i += 1) {
    const sb = specBlocks[i];
    if (sb === undefined) continue;
    const ws1Count = readSpecWeaponSetNodeSet(sb.inner, 1).size;
    const ws2Count = readSpecWeaponSetNodeSet(sb.inner, 2).size;
    const ws3Count = readSpecWeaponSetNodeSet(sb.inner, 3).size;
    totalWs3Count += ws3Count;
    specs.push({ specIndex: i + 1, ws1Count, ws2Count, ws3Count });
  }
  const active = specs[activeSpecIndex - 1] ?? specs[0];
  return {
    activeSpecIndex,
    specs,
    activeWs1Count: active?.ws1Count ?? 0,
    activeWs2Count: active?.ws2Count ?? 0,
    activeWs3Count: active?.ws3Count ?? 0,
    totalWs3Count,
    hasWeaponSet3: totalWs3Count > 0,
  };
}

function removeTagWithIndentLine(xml: string, start: number, end: number): string {
  let lineStart = start;
  while (lineStart > 0 && (xml[lineStart - 1] === " " || xml[lineStart - 1] === "\t")) {
    lineStart -= 1;
  }
  let lineEnd = end;
  if (xml[lineEnd] === "\r" && xml[lineEnd + 1] === "\n") {
    lineEnd += 2;
  } else if (xml[lineEnd] === "\n") {
    lineEnd += 1;
  } else if (lineStart > 0 && xml[lineStart - 1] === "\n") {
    lineStart -= 1;
    if (lineStart > 0 && xml[lineStart - 1] === "\r") {
      lineStart -= 1;
    }
  }
  return `${xml.slice(0, lineStart)}${xml.slice(lineEnd)}`;
}

function stripCsvAttrNodes(
  openTag: string,
  attrName: string,
  excluded: ReadonlySet<number>,
  removedOut: Set<number>,
): string {
  const attrs = parseXmlAttributes(openTag);
  const raw = attrs[attrName];
  if (raw === undefined) {
    return openTag;
  }
  const ordered = parseOrderedIntCsv(raw);
  const kept: number[] = [];
  let changed = false;
  for (const id of ordered) {
    if (excluded.has(id)) {
      removedOut.add(id);
      changed = true;
    } else {
      kept.push(id);
    }
  }
  return changed ? setTagAttribute(openTag, attrName, kept.join(",")) : openTag;
}

function stripOverridesBlock(
  specInner: string,
  exclusiveNodes: ReadonlySet<number>,
  removedAttrOut: Set<number>,
): string {
  const ovBlocks = findXmlTagBlocks(specInner, "Overrides");
  let out = specInner;
  for (let i = ovBlocks.length - 1; i >= 0; i -= 1) {
    const ov = ovBlocks[i];
    if (ov === undefined || ov.selfClosing) continue;
    let inner = ov.inner;

    const attrBlocks = findXmlTagBlocks(inner, "AttributeOverride");
    for (let j = attrBlocks.length - 1; j >= 0; j -= 1) {
      const ab = attrBlocks[j];
      if (ab === undefined) continue;
      const openEnd = ab.full.indexOf(">") + 1;
      let newOpen = ab.full.slice(0, openEnd);
      newOpen = stripCsvAttrNodes(newOpen, "strNodes", exclusiveNodes, removedAttrOut);
      newOpen = stripCsvAttrNodes(newOpen, "dexNodes", exclusiveNodes, removedAttrOut);
      newOpen = stripCsvAttrNodes(newOpen, "intNodes", exclusiveNodes, removedAttrOut);
      let abInner = ab.inner;
      if (!ab.selfClosing && abInner.includes("<other")) {
        const otherBlocks = findXmlTagBlocks(abInner, "other");
        for (let k = otherBlocks.length - 1; k >= 0; k -= 1) {
          const ob = otherBlocks[k];
          if (ob === undefined) continue;
          const rawId = parseXmlAttributes(ob.header).id;
          const numId = rawId !== undefined && /^\d+$/.test(rawId) ? Number.parseInt(rawId, 10) : 0;
          if (numId > 0 && exclusiveNodes.has(numId)) {
            removedAttrOut.add(numId);
            abInner = removeTagWithIndentLine(abInner, ob.start, ob.end);
          }
        }
      }
      const rebuiltAb = ab.selfClosing ? newOpen : `${newOpen}${abInner}</AttributeOverride>`;
      inner = `${inner.slice(0, ab.start)}${rebuiltAb}${inner.slice(ab.end)}`;
    }

    const varBlocks = findXmlTagBlocks(inner, "VariantOverride");
    for (let j = varBlocks.length - 1; j >= 0; j -= 1) {
      const vb = varBlocks[j];
      if (vb === undefined) continue;
      const rawId = parseXmlAttributes(vb.header).nodeId;
      const numId = rawId !== undefined && /^\d+$/.test(rawId) ? Number.parseInt(rawId, 10) : 0;
      if (numId > 0 && exclusiveNodes.has(numId)) {
        inner = removeTagWithIndentLine(inner, vb.start, vb.end);
      }
    }

    const openEnd = ov.full.indexOf(">") + 1;
    const rebuiltOv = `${ov.full.slice(0, openEnd)}${inner}</Overrides>`;
    out = `${out.slice(0, ov.start)}${rebuiltOv}${out.slice(ov.end)}`;
  }
  return out;
}

function stripSocketsBlock(
  specInner: string,
  exclusiveNodes: ReadonlySet<number>,
  removedSocketOut: Set<number>,
): string {
  const sockContainers = findXmlTagBlocks(specInner, "Sockets");
  let out = specInner;
  for (let i = sockContainers.length - 1; i >= 0; i -= 1) {
    const sc = sockContainers[i];
    if (sc === undefined || sc.selfClosing) continue;
    let inner = sc.inner;
    const sockBlocks = findXmlTagBlocks(inner, "Socket");
    for (let j = sockBlocks.length - 1; j >= 0; j -= 1) {
      const sb = sockBlocks[j];
      if (sb === undefined) continue;
      const rawId = parseXmlAttributes(sb.header).nodeId;
      const numId = rawId !== undefined && /^\d+$/.test(rawId) ? Number.parseInt(rawId, 10) : 0;
      if (numId > 0 && exclusiveNodes.has(numId)) {
        removedSocketOut.add(numId);
        inner = removeTagWithIndentLine(inner, sb.start, sb.end);
      }
    }
    const openEnd = sc.full.indexOf(">") + 1;
    const rebuilt = `${sc.full.slice(0, openEnd)}${inner}</Sockets>`;
    out = `${out.slice(0, sc.start)}${rebuilt}${out.slice(sc.end)}`;
  }
  return out;
}

function collectTreeSocketNodeIds(treeInner: string): Set<number> {
  const allocated = new Set<number>();
  for (const sb of findXmlTagBlocks(treeInner, "Spec")) {
    if (sb.selfClosing) continue;
    for (const sc of findXmlTagBlocks(sb.inner, "Sockets")) {
      if (sc.selfClosing) continue;
      for (const sock of findXmlTagBlocks(sc.inner, "Socket")) {
        const rawId = parseXmlAttributes(sock.header).nodeId;
        if (rawId !== undefined && /^\d+$/.test(rawId)) {
          const numId = Number.parseInt(rawId, 10);
          if (numId > 0) allocated.add(numId);
        }
      }
    }
  }
  return allocated;
}

function stripItemsWeaponSetRefs(
  xml: string,
  weaponSet: WeaponSetIndex,
  removedSockets: ReadonlySet<number>,
): string {
  const itemsBlock = findFirstXmlTag(xml, "Items");
  if (itemsBlock === null || itemsBlock.selfClosing) {
    return xml;
  }
  const openEnd = itemsBlock.full.indexOf(">") + 1;
  let itemsOpen = itemsBlock.full.slice(0, openEnd);
  const itemsAttrs = parseXmlAttributes(itemsBlock.header);
  if (itemsAttrs.weaponSet === String(weaponSet)) {
    itemsOpen = setTagAttribute(itemsOpen, "weaponSet", "1");
  }
  if (weaponSet === 2 && itemsAttrs.useSecondWeaponSet === "true") {
    itemsOpen = setTagAttribute(itemsOpen, "useSecondWeaponSet", "false");
  }

  let inner = itemsBlock.inner;
  const itemSetBlocks = findXmlTagBlocks(inner, "ItemSet");
  for (let i = itemSetBlocks.length - 1; i >= 0; i -= 1) {
    const isb = itemSetBlocks[i];
    if (isb === undefined) continue;
    const isOpenEnd = isb.full.indexOf(">") + 1;
    let isOpen = isb.full.slice(0, isOpenEnd);
    const isAttrs = parseXmlAttributes(isb.header);
    if (isAttrs.weaponSet === String(weaponSet)) {
      isOpen = setTagAttribute(isOpen, "weaponSet", "1");
    }
    if (weaponSet === 2 && isAttrs.useSecondWeaponSet === "true") {
      isOpen = setTagAttribute(isOpen, "useSecondWeaponSet", "false");
    }
    let isInner = isb.inner;
    if (removedSockets.size > 0 && !isb.selfClosing) {
      const sockUrls = findXmlTagBlocks(isInner, "SocketIdURL");
      for (let j = sockUrls.length - 1; j >= 0; j -= 1) {
        const su = sockUrls[j];
        if (su === undefined) continue;
        const rawId = parseXmlAttributes(su.header).nodeId;
        const numId = rawId !== undefined && /^\d+$/.test(rawId) ? Number.parseInt(rawId, 10) : 0;
        if (numId > 0 && removedSockets.has(numId)) {
          isInner = removeTagWithIndentLine(isInner, su.start, su.end);
        }
      }
    }
    const rebuiltSet = isb.selfClosing ? isOpen : `${isOpen}${isInner}</ItemSet>`;
    inner = `${inner.slice(0, isb.start)}${rebuiltSet}${inner.slice(isb.end)}`;
  }

  const rebuiltItems = `${itemsOpen}${inner}</Items>`;
  return `${xml.slice(0, itemsBlock.start)}${rebuiltItems}${xml.slice(itemsBlock.end)}`;
}

/**
 * Pure, side-effect-free removal of a weapon set (`1`, `2`, or `3`) from `<PathOfBuilding2>` XML.
 * Removes exclusive nodes from `<Spec nodes>`, clears/removes `<WeaponSetN>`, prunes matching
 * `<AttributeOverride>`/`<VariantOverride>`/`<Socket>`/`<SocketIdURL>` entries, and resets active
 * `<Items>`/`<ItemSet>` weaponSet selection if it targeted the removed set.
 */
export function stripWeaponSetFromBuildXml(
  xml: string,
  weaponSet: WeaponSetIndex,
): StripWeaponSetXmlResult {
  const treeBlock = findFirstXmlTag(xml, "Tree");
  if (treeBlock === null || treeBlock.selfClosing) {
    return {
      xml,
      changed: false,
      weaponSet,
      removedNodeIds: [],
      removedAttributeOverrideIds: [],
      removedSocketNodeIds: [],
    };
  }

  const specBlocks = findXmlTagBlocks(treeBlock.inner, "Spec");
  const removedNodes = new Set<number>();
  const removedAttrs = new Set<number>();
  const removedSockets = new Set<number>();
  let treeInner = treeBlock.inner;
  let anyChanged = false;

  for (let i = specBlocks.length - 1; i >= 0; i -= 1) {
    const sb = specBlocks[i];
    if (sb === undefined || sb.selfClosing) continue;
    const targetNodes = readSpecWeaponSetNodeSet(sb.inner, weaponSet);
    const wsTagBlocks = findXmlTagBlocks(sb.inner, `WeaponSet${weaponSet}`);
    if (targetNodes.size === 0 && (weaponSet !== 3 || wsTagBlocks.length === 0)) {
      continue;
    }

    const otherWsNodes = new Set<number>();
    for (const otherWs of [1, 2, 3] as const) {
      if (otherWs === weaponSet) continue;
      for (const nid of readSpecWeaponSetNodeSet(sb.inner, otherWs)) {
        otherWsNodes.add(nid);
      }
    }
    const exclusiveNodes = new Set<number>();
    for (const nid of targetNodes) {
      if (!otherWsNodes.has(nid)) {
        exclusiveNodes.add(nid);
      }
    }

    const specOpenEnd = sb.full.indexOf(">") + 1;
    let newSpecOpen = sb.full.slice(0, specOpenEnd);
    if (exclusiveNodes.size > 0) {
      newSpecOpen = stripCsvAttrNodes(newSpecOpen, "nodes", exclusiveNodes, removedNodes);
    }

    let specInner = sb.inner;
    for (let j = wsTagBlocks.length - 1; j >= 0; j -= 1) {
      const wsb = wsTagBlocks[j];
      if (wsb === undefined) continue;
      if (weaponSet === 3) {
        specInner = removeTagWithIndentLine(specInner, wsb.start, wsb.end);
      } else {
        const wOpenEnd = wsb.full.indexOf(">") + 1;
        const clearedTag = setTagAttribute(wsb.full.slice(0, wOpenEnd), "nodes", "");
        const rebuiltWs = wsb.selfClosing
          ? clearedTag
          : `${clearedTag}${wsb.inner}</WeaponSet${weaponSet}>`;
        specInner = `${specInner.slice(0, wsb.start)}${rebuiltWs}${specInner.slice(wsb.end)}`;
      }
    }

    if (exclusiveNodes.size > 0) {
      specInner = stripOverridesBlock(specInner, exclusiveNodes, removedAttrs);
      specInner = stripSocketsBlock(specInner, exclusiveNodes, removedSockets);
      for (const nid of exclusiveNodes) {
        removedNodes.add(nid);
      }
      anyChanged = true;
    } else if (targetNodes.size > 0 || (weaponSet === 3 && wsTagBlocks.length > 0)) {
      // Target WS tag was cleared or an empty <WeaponSet3/> tag was removed.
      anyChanged = true;
    }

    const rebuiltSpec = `${newSpecOpen}${specInner}</Spec>`;
    treeInner = `${treeInner.slice(0, sb.start)}${rebuiltSpec}${treeInner.slice(sb.end)}`;
  }

  if (!anyChanged) {
    return {
      xml,
      changed: false,
      weaponSet,
      removedNodeIds: [],
      removedAttributeOverrideIds: [],
      removedSocketNodeIds: [],
    };
  }

  const stillAllocatedSockets =
    removedSockets.size > 0 ? collectTreeSocketNodeIds(treeInner) : new Set<number>();
  const globallyRemovedSockets = new Set<number>();
  for (const sid of removedSockets) {
    if (!stillAllocatedSockets.has(sid)) {
      globallyRemovedSockets.add(sid);
    }
  }

  const treeOpenEnd = treeBlock.full.indexOf(">") + 1;
  const rebuiltTree = `${treeBlock.full.slice(0, treeOpenEnd)}${treeInner}</Tree>`;
  let nextXml = `${xml.slice(0, treeBlock.start)}${rebuiltTree}${xml.slice(treeBlock.end)}`;
  nextXml = stripItemsWeaponSetRefs(nextXml, weaponSet, globallyRemovedSockets);

  return {
    xml: nextXml,
    changed: true,
    weaponSet,
    removedNodeIds: [...removedNodes].sort((a, b) => a - b),
    removedAttributeOverrideIds: [...removedAttrs].sort((a, b) => a - b),
    removedSocketNodeIds: [...removedSockets].sort((a, b) => a - b),
  };
}
