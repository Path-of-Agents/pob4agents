// SPDX-License-Identifier: GPL-3.0-only

import { scanXmlOpenTags, scanXmlTagBlocks } from "@pob4agents/game-data";
import {
  type AlternateClassStartBinding,
  findDisconnectedPassiveNodes,
  loadTreeGraphFromTree,
  type TreeGraphData,
} from "@pob4agents/lua-bridge";
import { extractActiveSpecNodeIds, findActiveSpecAttrs } from "../classify.js";
import { decodeXmlEntities, readXmlAttr } from "../xml_text.js";
import {
  formatFoxIdolUnsimulatedWarning,
  hasFoxIdolEnablerInRaw,
  partitionItemBondedLines,
} from "./fox_idol_bonded.js";
import { type EquippedItemRawTuple, scanResOverrideLinesInItems } from "./res_override.js";

const JEWEL_SLOT_NAME_RE = /^Jewel\s+(\d+)$/i;
const ALTERNATE_CLASS_START_RE =
  /\bCan Allocate Passive(?: Skills)? from the ([A-Za-z]+)'s starting point\b/i;

export interface XmlBuildMeta {
  readonly className: string;
  readonly ascendClassName: string;
  readonly classId?: number | undefined;
  readonly level?: number | undefined;
  readonly treeVersion?: string | undefined;
}

export interface XmlEquippedItem {
  readonly slotName: string;
  readonly itemId: number;
  readonly itemName: string;
  readonly rawText: string;
}

export interface BondedAffectedItem {
  readonly slot: string;
  readonly itemId: number;
  readonly bondedLines: readonly string[];
  readonly hasRuneHeader: boolean;
  readonly stripped: boolean;
  readonly gatedByEngine: boolean;
}

export interface AnalyzeBuildXmlOptions {
  readonly engineDir?: string | undefined;
  readonly treeGraph?: TreeGraphData | undefined;
}

export interface XmlPostLoadAnalysisResult {
  readonly fixups: readonly Record<string, unknown>[];
  readonly warnings: readonly string[];
  readonly disconnectedNodesDropped: number;
  readonly requestedNodeCount: number;
  readonly loadedNodeCount: number;
  readonly droppedNodeIds: readonly number[];
}

export function parseBuildMetaFromXml(xmlText: string): XmlBuildMeta {
  const buildAttrs = scanXmlOpenTags(xmlText, "Build", { caseInsensitive: true })[0]?.header ?? "";
  const className = (readXmlAttr(buildAttrs, "className") ?? "").trim();
  const ascendClassName = (readXmlAttr(buildAttrs, "ascendClassName") ?? "").trim();
  const levelStr = readXmlAttr(buildAttrs, "level");
  const level =
    levelStr !== undefined && /^\d+$/.test(levelStr.trim())
      ? Number.parseInt(levelStr.trim(), 10)
      : undefined;

  const chosenSpec = findActiveSpecAttrs(xmlText) ?? "";
  const classIdStr = readXmlAttr(chosenSpec, "classId");
  const classId =
    classIdStr !== undefined && /^\d+$/.test(classIdStr.trim())
      ? Number.parseInt(classIdStr.trim(), 10)
      : undefined;
  const treeVersion = readXmlAttr(chosenSpec, "treeVersion")?.trim() || undefined;

  return { className, ascendClassName, classId, level, treeVersion };
}

function extractItemTitle(rawText: string): string {
  const lines = rawText
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .split("\n")
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0);
  if (lines.length === 0) {
    return "";
  }
  if (lines[0]?.toLowerCase().startsWith("rarity:") && lines[1] !== undefined) {
    return lines[1];
  }
  return lines[0] ?? "";
}

/**
 * Extract equipped `<Item>` entries from a PoB2 build XML (`<Items>` `<Slot>` + `<Item>`).
 */
export function extractEquippedItemsFromXml(xmlText: string): readonly XmlEquippedItem[] {
  const itemsBlock = scanXmlTagBlocks(xmlText, "Items", { caseInsensitive: true })[0];
  if (itemsBlock === undefined || itemsBlock.selfClosing) {
    return [];
  }
  const itemsAttrs = itemsBlock.header;
  const itemsBody = itemsBlock.inner;
  const activeSetId = (readXmlAttr(itemsAttrs, "activeItemSet") ?? "1").trim();

  let slotSearchRegion = itemsBody;
  const itemSets = scanXmlTagBlocks(itemsBody, "ItemSet", { caseInsensitive: true }).map((blk) => ({
    id: (readXmlAttr(blk.header, "id") ?? "").trim(),
    body: blk.inner,
  }));
  if (itemSets.length > 0) {
    const chosen = itemSets.find((s) => s.id === activeSetId) ?? itemSets[0];
    if (chosen !== undefined) {
      slotSearchRegion = chosen.body;
    }
  }

  const slotByItemId = new Map<number, string>();
  for (const slotTag of scanXmlOpenTags(slotSearchRegion, "Slot", { caseInsensitive: true })) {
    const attrs = slotTag.header;
    const sname = (readXmlAttr(attrs, "name") ?? "").trim();
    const idRaw = (readXmlAttr(attrs, "itemId") ?? "").trim();
    const iid = /^\d+$/.test(idRaw) ? Number.parseInt(idRaw, 10) : 0;
    if (sname.length > 0 && iid > 0 && !slotByItemId.has(iid)) {
      slotByItemId.set(iid, sname);
    }
  }
  if (slotByItemId.size === 0) {
    return [];
  }

  const equipped: XmlEquippedItem[] = [];
  for (const itemBlock of scanXmlTagBlocks(itemsBody, "Item", { caseInsensitive: true })) {
    const attrs = itemBlock.header;
    const idRaw = (readXmlAttr(attrs, "id") ?? "").trim();
    const iid = /^\d+$/.test(idRaw) ? Number.parseInt(idRaw, 10) : 0;
    const slotName = slotByItemId.get(iid);
    if (slotName !== undefined) {
      const rawText = decodeXmlEntities(itemBlock.inner).trim();
      if (rawText.length > 0) {
        equipped.push({
          slotName,
          itemId: iid,
          itemName: extractItemTitle(rawText),
          rawText,
        });
      }
    }
  }
  return equipped;
}

/**
 * Extract socketed `AlternateClassStart` (e.g. `Split Personality`) jewel bindings from build XML
 * across both `<Tree><Spec><Sockets><Socket .../>` and `<Items><ItemSet><Slot name="Jewel <id>"/>`.
 */
export function extractAlternateClassStartsFromXml(
  xmlText: string,
): readonly AlternateClassStartBinding[] {
  const itemsBlock = scanXmlTagBlocks(xmlText, "Items", { caseInsensitive: true })[0];
  if (itemsBlock === undefined || itemsBlock.selfClosing) {
    return [];
  }
  const itemsBody = itemsBlock.inner;
  const classByItemId = new Map<number, string>();
  for (const itemBlock of scanXmlTagBlocks(itemsBody, "Item", { caseInsensitive: true })) {
    const idRaw = (readXmlAttr(itemBlock.header, "id") ?? "").trim();
    const iid = /^\d+$/.test(idRaw) ? Number.parseInt(idRaw, 10) : 0;
    if (iid > 0) {
      const rawText = decodeXmlEntities(itemBlock.inner);
      const m = ALTERNATE_CLASS_START_RE.exec(rawText);
      if (m?.[1] !== undefined) {
        classByItemId.set(iid, m[1]);
      }
    }
  }
  if (classByItemId.size === 0) {
    return [];
  }

  const bindings = new Map<number, string>();
  const seenSocketNodes = new Set<number>();
  const recordSocket = (nodeId: number, itemId: number): void => {
    if (nodeId <= 0 || itemId <= 0 || bindings.has(nodeId)) {
      return;
    }
    const cls = classByItemId.get(itemId);
    if (cls !== undefined) {
      bindings.set(nodeId, cls);
    }
  };

  const treeBlock = scanXmlTagBlocks(xmlText, "Tree", { caseInsensitive: true })[0];
  if (treeBlock !== undefined && !treeBlock.selfClosing) {
    const activeSpecRaw = (readXmlAttr(treeBlock.header, "activeSpec") ?? "1").trim();
    const activeSpecIdx = /^\d+$/.test(activeSpecRaw)
      ? Math.max(1, Number.parseInt(activeSpecRaw, 10))
      : 1;
    const specBlocks = scanXmlTagBlocks(treeBlock.inner, "Spec", { caseInsensitive: true });
    const chosenBody = specBlocks[activeSpecIdx - 1]?.inner ?? specBlocks[0]?.inner ?? "";
    for (const sockTag of scanXmlOpenTags(chosenBody, "Socket", { caseInsensitive: true })) {
      const attrs = sockTag.header;
      const nidRaw = (readXmlAttr(attrs, "nodeId") ?? "").trim();
      const iidRaw = (readXmlAttr(attrs, "itemId") ?? "").trim();
      if (/^\d+$/.test(nidRaw) && /^\d+$/.test(iidRaw)) {
        const nodeId = Number.parseInt(nidRaw, 10);
        const itemId = Number.parseInt(iidRaw, 10);
        if (nodeId > 0) {
          seenSocketNodes.add(nodeId);
        }
        recordSocket(nodeId, itemId);
      }
    }
  }

  for (const eq of extractEquippedItemsFromXml(xmlText)) {
    const m = JEWEL_SLOT_NAME_RE.exec(eq.slotName);
    if (m?.[1] !== undefined) {
      const nodeId = Number.parseInt(m[1], 10);
      if (!seenSocketNodes.has(nodeId)) {
        recordSocket(nodeId, eq.itemId);
      }
    }
  }

  return [...bindings.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([socketNodeId, className]) => ({ socketNodeId, className }));
}

export function formatBondedNonShamanWarning(
  ascendClassName: string,
  affectedCount: number,
  strippedSlots: readonly string[],
): string {
  const ascLabel = ascendClassName.trim() || "None";
  const tail =
    strippedSlots.length > 0
      ? `; stripped explicit lines on ${JSON.stringify(strippedSlots)}`
      : " (gated off by engine)";
  return (
    `[bonded-non-shaman] Non-Shaman build (${ascLabel}) has inactive \`Bonded:\` bonus line(s) on ` +
    `${affectedCount} equipped item(s) — only the extra \`Bonded:\` lines require Shaman's 'Wisdom of the Maji' ` +
    `(CanUseBondedModifiers)${tail}; each rune's primary modifiers still apply.`
  );
}

export interface TreeDisconnectedWarningContext {
  readonly ws1Dropped?: readonly number[] | undefined;
  readonly ws2Dropped?: readonly number[] | undefined;
  readonly ws3Dropped?: readonly number[] | undefined;
}

export function extractActiveSpecWeaponSetNodeIds(xmlText: string): {
  readonly ws1: ReadonlySet<number>;
  readonly ws2: ReadonlySet<number>;
  readonly ws3: ReadonlySet<number>;
} {
  const empty = { ws1: new Set<number>(), ws2: new Set<number>(), ws3: new Set<number>() };
  const treeBlock = scanXmlTagBlocks(xmlText, "Tree", { caseInsensitive: true })[0];
  if (treeBlock === undefined || treeBlock.selfClosing) {
    return empty;
  }
  const activeSpecRaw = (readXmlAttr(treeBlock.header, "activeSpec") ?? "1").trim();
  const activeSpecIdx = /^\d+$/.test(activeSpecRaw)
    ? Math.max(1, Number.parseInt(activeSpecRaw, 10))
    : 1;
  const specBlocks = scanXmlTagBlocks(treeBlock.inner, "Spec", { caseInsensitive: true });
  const chosenBody = specBlocks[activeSpecIdx - 1]?.inner ?? specBlocks[0]?.inner ?? "";
  const parseWs = (num: 1 | 2 | 3): Set<number> => {
    const out = new Set<number>();
    const wsTag = scanXmlOpenTags(chosenBody, `WeaponSet${num}`, { caseInsensitive: true })[0];
    const nodesAttr = wsTag !== undefined ? (readXmlAttr(wsTag.header, "nodes") ?? "") : "";
    for (const tok of nodesAttr.matchAll(/\d+/g)) {
      const id = Number.parseInt(tok[0], 10);
      if (Number.isInteger(id) && id > 0) out.add(id);
    }
    return out;
  };
  return { ws1: parseWs(1), ws2: parseWs(2), ws3: parseWs(3) };
}

export function buildTreeDisconnectedWsContext(
  xmlText: string | undefined,
  droppedIds: readonly number[],
): TreeDisconnectedWarningContext | undefined {
  if (xmlText === undefined || droppedIds.length === 0 || !xmlText.includes("<WeaponSet")) {
    return undefined;
  }
  const ws = extractActiveSpecWeaponSetNodeIds(xmlText);
  const ws1Dropped = droppedIds.filter((id) => ws.ws1.has(id));
  const ws2Dropped = droppedIds.filter((id) => ws.ws2.has(id));
  const ws3Dropped = droppedIds.filter((id) => ws.ws3.has(id));
  if (ws1Dropped.length === 0 && ws2Dropped.length === 0 && ws3Dropped.length === 0) {
    return undefined;
  }
  return {
    ...(ws1Dropped.length > 0 ? { ws1Dropped } : {}),
    ...(ws2Dropped.length > 0 ? { ws2Dropped } : {}),
    ...(ws3Dropped.length > 0 ? { ws3Dropped } : {}),
  };
}

export function formatTreeDisconnectedWarning(
  requestedCount: number,
  loadedCount: number,
  droppedIds: readonly number[],
  context?: TreeDisconnectedWarningContext | undefined,
): string {
  const shown = droppedIds.slice(0, 20);
  const remaining = droppedIds.length - shown.length;
  const idList =
    shown.length > 0
      ? `; dropped: [${shown.join(", ")}${remaining > 0 ? `, +${remaining} more` : ""}]`
      : "";
  const wsParts: string[] = [];
  const pushWs = (label: string, ids: readonly number[] | undefined): void => {
    if (ids === undefined || ids.length === 0) return;
    const cap = ids.slice(0, 10);
    const more = ids.length - cap.length;
    wsParts.push(`${label}: [${cap.join(", ")}${more > 0 ? `, +${more} more` : ""}]`);
  };
  pushWs("WS1", context?.ws1Dropped);
  pushWs("WS2", context?.ws2Dropped);
  pushWs("WS3", context?.ws3Dropped);
  const wsSuffix = wsParts.length > 0 ? ` (${wsParts.join("; ")})` : "";
  return (
    `[tree-disconnected] ${droppedIds.length} passive node(s) from input XML were dropped on load ` +
    `(${requestedCount} requested -> ${loadedCount} allocated${idList}${wsSuffix}; disconnected from class start ` +
    "or invalid for active treeVersion)."
  );
}

export function scanNonShamanBondedInXml(
  xmlText: string,
  ascendClassNameOverride?: string | undefined,
): {
  readonly fixups: readonly Record<string, unknown>[];
  readonly warnings: readonly string[];
  readonly affectedItems: readonly BondedAffectedItem[];
} {
  const asc = (ascendClassNameOverride ?? parseBuildMetaFromXml(xmlText).ascendClassName).trim();
  if (
    asc.toLowerCase() === "shaman" ||
    (!xmlText.includes("Bonded:") &&
      !xmlText.includes("Fox Idol") &&
      !xmlText.includes("狐狸魔偶") &&
      !hasFoxIdolEnablerInRaw(xmlText))
  ) {
    return { fixups: [], warnings: [], affectedItems: [] };
  }
  const equipped = extractEquippedItemsFromXml(xmlText);
  const affected: BondedAffectedItem[] = [];
  const fixups: Record<string, unknown>[] = [];
  const warnings: string[] = [];
  let hasFoxIdol = false;
  for (const item of equipped) {
    if (
      !item.rawText.includes("Bonded:") &&
      !item.rawText.includes("Fox Idol") &&
      !item.rawText.includes("狐狸魔偶") &&
      !hasFoxIdolEnablerInRaw(item.rawText)
    ) {
      continue;
    }
    const part = partitionItemBondedLines(item.slotName, item.rawText);
    if (part.hasFoxIdolOnBodyArmour) {
      hasFoxIdol = true;
      fixups.push({
        issue: "fox_idol_bonded_unsimulated",
        kind: "pob2_unsimulated_fox_idol_bonded",
        slot: item.slotName,
        itemId: item.itemId,
        ascendClassName: asc || "None",
        idolRunes: part.idolRunes,
        localIdolBondedLines: part.localIdolBondedLines,
      });
      warnings.push(
        formatFoxIdolUnsimulatedWarning(asc, part.localIdolBondedLines.length, part.idolRunes),
      );
    }
    if (part.inactiveBondedLines.length === 0) {
      continue;
    }
    affected.push({
      slot: item.slotName,
      itemId: item.itemId,
      bondedLines: part.inactiveBondedLines,
      hasRuneHeader: part.hasRuneHeader,
      stripped: false,
      gatedByEngine: part.hasRuneHeader,
    });
  }
  if (hasFoxIdol && affected.length > 0) {
    fixups.push({
      issue: "non_shaman_bonded_runes",
      kind: "inactive_bonded_rune_lines",
      ascendClassName: asc || "None",
      affectedItems: affected,
      strippedSlots: [],
    });
    warnings.push(formatBondedNonShamanWarning(asc, affected.length, []));
  }
  return { fixups, warnings, affectedItems: hasFoxIdol ? affected : [] };
}

/**
 * Static/offline post-load warning analyzer for raw PoE2 build XML:
 * computes `tree-disconnected` (when `treeGraph` or `engineDir` is supplied),
 * `bonded-non-shaman`, and `res-override-line` warnings without requiring a live Lua worker.
 */
export function analyzeBuildXmlPostLoadWarnings(
  xmlText: string,
  options: AnalyzeBuildXmlOptions = {},
): XmlPostLoadAnalysisResult {
  const fixups: Record<string, unknown>[] = [];
  const warnings: string[] = [];
  const meta = parseBuildMetaFromXml(xmlText);

  const requestedNodes = extractActiveSpecNodeIds(xmlText);
  let disconnectedNodesDropped = 0;
  let requestedNodeCount = requestedNodes.length;
  let loadedNodeCount = requestedNodes.length;
  let droppedNodeIds: readonly number[] = [];

  if (requestedNodes.length > 0) {
    const graph =
      options.treeGraph ??
      (options.engineDir !== undefined
        ? loadTreeGraphFromTree(options.engineDir, meta.treeVersion)
        : null);
    if (graph !== null) {
      const alternateClassStarts = extractAlternateClassStartsFromXml(xmlText);
      const disc = findDisconnectedPassiveNodes(requestedNodes, graph, {
        className: meta.className,
        classId: meta.classId,
        ascendClassName: meta.ascendClassName,
        ...(alternateClassStarts.length > 0 ? { alternateClassStarts } : {}),
      });
      disconnectedNodesDropped = disc.disconnectedNodesDropped;
      requestedNodeCount = disc.requestedNodeCount;
      loadedNodeCount = disc.connectedNodeCount;
      droppedNodeIds = disc.droppedNodeIds.slice(0, 20);
      if (disc.disconnectedNodesDropped > 0) {
        fixups.push({
          issue: "tree_disconnected",
          kind: "disconnected_passive_nodes",
          disconnectedNodesDropped: disc.disconnectedNodesDropped,
          requestedNodeCount: disc.requestedNodeCount,
          loadedNodeCount: disc.connectedNodeCount,
          droppedNodeIds,
        });
        warnings.push(
          formatTreeDisconnectedWarning(
            disc.requestedNodeCount,
            disc.connectedNodeCount,
            disc.droppedNodeIds,
            buildTreeDisconnectedWsContext(xmlText, disc.droppedNodeIds),
          ),
        );
      }
    }
  }

  const bonded = scanNonShamanBondedInXml(xmlText, meta.ascendClassName);
  fixups.push(...bonded.fixups);
  warnings.push(...bonded.warnings);

  const equippedTuples: EquippedItemRawTuple[] = extractEquippedItemsFromXml(xmlText).map((it) => ({
    slotName: it.slotName,
    itemName: it.itemName,
    rawText: it.rawText,
  }));
  const resScan = scanResOverrideLinesInItems(equippedTuples);
  if (resScan.matches.length > 0) {
    fixups.push({
      issue: "res_override_lines",
      kind: "asymmetric_resistance_is_lines",
      affectedElements: resScan.affectedElements,
      affectedSlots: resScan.affectedSlots,
      matches: resScan.matches,
    });
    warnings.push(...resScan.warnings);
  }

  return {
    fixups,
    warnings,
    disconnectedNodesDropped,
    requestedNodeCount,
    loadedNodeCount,
    droppedNodeIds,
  };
}
