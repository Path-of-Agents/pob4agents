// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import type { TreeApplySpecEntry } from "@pob4agents/schema";
import {
  findFirstXmlTag,
  findXmlTagBlocks,
  parseIntCsvSet,
  parseXmlAttributes,
  setTagAttribute,
} from "./xml_utils.js";

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function sortedUnique(ids: readonly number[] | undefined): number[] {
  const out = new Set<number>();
  for (const id of ids ?? []) {
    if (Number.isInteger(id) && id > 0) out.add(id);
  }
  return [...out].sort((a, b) => a - b);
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
  }
  return `${xml.slice(0, lineStart)}${xml.slice(lineEnd)}`;
}

function filterCsvAttrByKeep(openTag: string, attrName: string, keep: ReadonlySet<number>): string {
  const raw = parseXmlAttributes(openTag)[attrName];
  if (raw === undefined || raw.trim().length === 0) return openTag;
  const kept: number[] = [];
  for (const m of raw.matchAll(/\d+/g)) {
    const n = Number.parseInt(m[0], 10);
    if (keep.has(n)) kept.push(n);
  }
  return setTagAttribute(openTag, attrName, kept.join(","));
}

function pruneSpecChildrenToAllocated(specInner: string, keep: ReadonlySet<number>): string {
  let out = specInner;

  const ovBlocks = findXmlTagBlocks(out, "Overrides");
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
      newOpen = filterCsvAttrByKeep(newOpen, "strNodes", keep);
      newOpen = filterCsvAttrByKeep(newOpen, "dexNodes", keep);
      newOpen = filterCsvAttrByKeep(newOpen, "intNodes", keep);
      let abInner = ab.inner;
      if (!ab.selfClosing && abInner.includes("<other")) {
        const others = findXmlTagBlocks(abInner, "other");
        for (let k = others.length - 1; k >= 0; k -= 1) {
          const ob = others[k];
          if (ob === undefined) continue;
          const rawId = parseXmlAttributes(ob.header).id;
          const numId = rawId !== undefined && /^\d+$/.test(rawId) ? Number.parseInt(rawId, 10) : 0;
          if (numId > 0 && !keep.has(numId)) {
            abInner = removeTagWithIndentLine(abInner, ob.start, ob.end);
          }
        }
      }
      const rebuilt = ab.selfClosing ? newOpen : `${newOpen}${abInner}</AttributeOverride>`;
      inner = `${inner.slice(0, ab.start)}${rebuilt}${inner.slice(ab.end)}`;
    }
    const varBlocks = findXmlTagBlocks(inner, "VariantOverride");
    for (let j = varBlocks.length - 1; j >= 0; j -= 1) {
      const vb = varBlocks[j];
      if (vb === undefined) continue;
      const rawId = parseXmlAttributes(vb.header).nodeId;
      const numId = rawId !== undefined && /^\d+$/.test(rawId) ? Number.parseInt(rawId, 10) : 0;
      if (numId > 0 && !keep.has(numId)) {
        inner = removeTagWithIndentLine(inner, vb.start, vb.end);
      }
    }
    const openEnd = ov.full.indexOf(">") + 1;
    out = `${out.slice(0, ov.start)}${ov.full.slice(0, openEnd)}${inner}</Overrides>${out.slice(ov.end)}`;
  }

  const sockContainers = findXmlTagBlocks(out, "Sockets");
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
      if (numId > 0 && !keep.has(numId)) {
        inner = removeTagWithIndentLine(inner, sb.start, sb.end);
      }
    }
    const openEnd = sc.full.indexOf(">") + 1;
    out = `${out.slice(0, sc.start)}${sc.full.slice(0, openEnd)}${inner}</Sockets>${out.slice(sc.end)}`;
  }
  return out;
}

function upsertWeaponSetTag(specInner: string, wsNum: 1 | 2 | 3, ids: readonly number[]): string {
  const tagName = `WeaponSet${wsNum}`;
  const blocks = findXmlTagBlocks(specInner, tagName);
  const csv = ids.join(",");
  if (wsNum === 3 && ids.length === 0) {
    let out = specInner;
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const b = blocks[i];
      if (b !== undefined) out = removeTagWithIndentLine(out, b.start, b.end);
    }
    return out;
  }
  if (blocks.length > 0) {
    const first = blocks[0];
    if (first === undefined) return specInner;
    const openEnd = first.full.indexOf(">") + 1;
    const nextOpen = setTagAttribute(first.full.slice(0, openEnd), "nodes", csv);
    const rebuilt = first.selfClosing ? nextOpen : `${nextOpen}${first.inner}</${tagName}>`;
    let out = `${specInner.slice(0, first.start)}${rebuilt}${specInner.slice(first.end)}`;
    for (let i = blocks.length - 1; i >= 1; i -= 1) {
      const dup = blocks[i];
      if (dup !== undefined) out = removeTagWithIndentLine(out, dup.start, dup.end);
    }
    return out;
  }
  const tagLine = `\t\t\t<${tagName} nodes="${csv}"/>\n`;
  if (specInner.trim().length === 0) {
    return `\n${tagLine}\t\t`;
  }
  return `${specInner.endsWith("\n") ? specInner : `${specInner}\n`}${tagLine}`;
}

/** Render a standalone `<Spec>...</Spec>` XML snippet for a routed passive allocation. */
export function renderSpecXmlSnippet(spec: TreeApplySpecEntry): string {
  const shared = sortedUnique(spec.shared);
  const ws1 = sortedUnique(spec.ws1);
  const ws2 = sortedUnique(spec.ws2);
  const ws3 = sortedUnique(spec.ws3);
  const allNodes = sortedUnique([...shared, ...ws1, ...ws2, ...ws3]);
  const attrs: string[] = [];
  if (spec.title !== undefined && spec.title.trim().length > 0) {
    attrs.push(`title="${escapeXmlAttr(spec.title.trim())}"`);
  }
  attrs.push(`treeVersion="${escapeXmlAttr(spec.treeVersion ?? "1_0")}"`);
  if (spec.classId !== undefined) {
    attrs.push(`classId="${spec.classId}"`);
    attrs.push(`classInternalId="${spec.classId}"`);
  }
  if (spec.ascendClassId !== undefined) {
    attrs.push(`ascendClassId="${spec.ascendClassId}"`);
  }
  attrs.push(`secondaryAscendClassId="nil"`);
  if (spec.ascendancyInternalId !== undefined) {
    attrs.push(`ascendancyInternalId="${escapeXmlAttr(spec.ascendancyInternalId)}"`);
  }
  attrs.push(`nodes="${allNodes.join(",")}"`);
  attrs.push(`masteryEffects=""`);

  const lines = [
    `\t\t<Spec ${attrs.join(" ")}>`,
    `\t\t\t<WeaponSet1 nodes="${ws1.join(",")}"/>`,
    `\t\t\t<WeaponSet2 nodes="${ws2.join(",")}"/>`,
    ...(ws3.length > 0 ? [`\t\t\t<WeaponSet3 nodes="${ws3.join(",")}"/>`] : []),
    `\t\t</Spec>`,
  ];
  return lines.join("\n");
}

function rewriteSingleSpecBlock(
  specFull: string,
  specHeader: string,
  specInner: string,
  specSelfClosing: boolean,
  entry: TreeApplySpecEntry,
): {
  readonly rebuilt: string;
  readonly changed: boolean;
  readonly addedNodeIds: readonly number[];
  readonly removedNodeIds: readonly number[];
} {
  const shared = sortedUnique(entry.shared);
  const ws1 = sortedUnique(entry.ws1);
  const ws2 = sortedUnique(entry.ws2);
  const ws3 = sortedUnique(entry.ws3);
  const nextAll = sortedUnique([...shared, ...ws1, ...ws2, ...ws3]);
  const nextAllSet = new Set<number>(nextAll);

  const prevAttrs = parseXmlAttributes(specHeader);
  const prevNodes = parseIntCsvSet(prevAttrs.nodes);
  const prevWs1 = parseIntCsvSet(
    findFirstXmlTag(specInner, "WeaponSet1") !== null
      ? parseXmlAttributes(findFirstXmlTag(specInner, "WeaponSet1")?.header ?? "").nodes
      : undefined,
  );
  const prevWs2 = parseIntCsvSet(
    findFirstXmlTag(specInner, "WeaponSet2") !== null
      ? parseXmlAttributes(findFirstXmlTag(specInner, "WeaponSet2")?.header ?? "").nodes
      : undefined,
  );
  const prevWs3 = parseIntCsvSet(
    findFirstXmlTag(specInner, "WeaponSet3") !== null
      ? parseXmlAttributes(findFirstXmlTag(specInner, "WeaponSet3")?.header ?? "").nodes
      : undefined,
  );

  const sameSet = (a: ReadonlySet<number>, b: readonly number[]): boolean =>
    a.size === b.length && b.every((id) => a.has(id));

  const titleChanged =
    entry.title !== undefined &&
    entry.title.trim().length > 0 &&
    (prevAttrs.title ?? "").trim() !== entry.title.trim();
  const classChanged =
    entry.classId !== undefined && (prevAttrs.classId ?? "") !== String(entry.classId);
  const ascChanged =
    entry.ascendClassId !== undefined &&
    (prevAttrs.ascendClassId ?? "") !== String(entry.ascendClassId);

  const nodesChanged =
    !sameSet(prevNodes, nextAll) ||
    !sameSet(prevWs1, ws1) ||
    !sameSet(prevWs2, ws2) ||
    !sameSet(prevWs3, ws3);

  const addedNodeIds = nextAll.filter((id) => !prevNodes.has(id));
  const removedNodeIds = [...prevNodes].filter((id) => !nextAllSet.has(id)).sort((a, b) => a - b);

  if (!nodesChanged && !titleChanged && !classChanged && !ascChanged) {
    return { rebuilt: specFull, changed: false, addedNodeIds: [], removedNodeIds: [] };
  }

  const openEnd = specFull.indexOf(">") + 1;
  let openTag = specSelfClosing ? `${specFull.slice(0, openEnd - 2)}>` : specFull.slice(0, openEnd);
  openTag = setTagAttribute(openTag, "nodes", nextAll.join(","));
  if (entry.title !== undefined && entry.title.trim().length > 0) {
    openTag = setTagAttribute(openTag, "title", escapeXmlAttr(entry.title.trim()));
  }
  if (entry.classId !== undefined) {
    openTag = setTagAttribute(openTag, "classId", String(entry.classId));
  }
  if (entry.ascendClassId !== undefined) {
    openTag = setTagAttribute(openTag, "ascendClassId", String(entry.ascendClassId));
  }
  if (entry.ascendancyInternalId !== undefined) {
    openTag = setTagAttribute(
      openTag,
      "ascendancyInternalId",
      escapeXmlAttr(entry.ascendancyInternalId),
    );
  }
  if (entry.treeVersion !== undefined && entry.treeVersion.trim().length > 0) {
    openTag = setTagAttribute(openTag, "treeVersion", escapeXmlAttr(entry.treeVersion.trim()));
  }

  let inner = specSelfClosing ? "" : pruneSpecChildrenToAllocated(specInner, nextAllSet);
  inner = upsertWeaponSetTag(inner, 1, ws1);
  inner = upsertWeaponSetTag(inner, 2, ws2);
  inner = upsertWeaponSetTag(inner, 3, ws3);

  return {
    rebuilt: `${openTag}${inner}</Spec>`,
    changed: true,
    addedNodeIds,
    removedNodeIds,
  };
}

export interface ApplyTreeSpecsXmlOptions {
  readonly specs: readonly TreeApplySpecEntry[];
  readonly specIndex?: number | undefined;
  readonly createSpec?: boolean | undefined;
  readonly activeSpec?: number | undefined;
}

export interface ApplyTreeSpecsXmlResult {
  readonly xml: string;
  readonly changed: boolean;
  readonly updatedSpecCount: number;
  readonly addedSpecCount: number;
  readonly addedNodeIds: readonly number[];
  readonly removedNodeIds: readonly number[];
  readonly activeSpecIndex: number;
}

/**
 * Pure, side-effect-free atomic update of one or more `<Spec>` blocks inside `<Tree>`
 * of a `<PathOfBuilding2>` XML document (replaces `nodes`, `<WeaponSet1/2/3>`, and
 * prunes orphaned `<Overrides>`/`<Sockets>`).
 */
export function applyTreeSpecsToBuildXml(
  xml: string,
  options: ApplyTreeSpecsXmlOptions,
): ApplyTreeSpecsXmlResult {
  if (options.specs.length === 0) {
    throw new AppError("POE2-NO-OP", "NoOp", "No tree specs provided to apply (POE2-NO-OP).", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  const treeBlock = findFirstXmlTag(xml, "Tree");
  if (treeBlock === null || treeBlock.selfClosing) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Build XML is missing a <Tree> section.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const treeAttrs = parseXmlAttributes(treeBlock.header);
  const existingSpecs = findXmlTagBlocks(treeBlock.inner, "Spec");
  const curActiveRaw = (treeAttrs.activeSpec ?? "1").trim();
  const curActiveIdx = /^\d+$/.test(curActiveRaw) ? Number.parseInt(curActiveRaw, 10) : 1;

  let treeInner = treeBlock.inner;
  let anyChanged = false;
  let updatedSpecCount = 0;
  let addedSpecCount = 0;
  const allAdded = new Set<number>();
  const allRemoved = new Set<number>();

  // Single-spec mode targeting explicit specIndex, activeSpec, or createSpec.
  if (options.specs.length === 1 && options.createSpec !== true && existingSpecs.length > 0) {
    const entry = options.specs[0];
    if (entry !== undefined) {
      const targetIdx =
        options.specIndex !== undefined
          ? options.specIndex
          : curActiveIdx >= 1 && curActiveIdx <= existingSpecs.length
            ? curActiveIdx
            : 1;
      const targetSpec = existingSpecs[targetIdx - 1];
      if (targetSpec === undefined) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `specIndex ${targetIdx} is out of range (build has ${existingSpecs.length} spec(s)).`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      const res = rewriteSingleSpecBlock(
        targetSpec.full,
        targetSpec.header,
        targetSpec.inner,
        targetSpec.selfClosing,
        entry,
      );
      if (res.changed) {
        treeInner = `${treeInner.slice(0, targetSpec.start)}${res.rebuilt}${treeInner.slice(targetSpec.end)}`;
        anyChanged = true;
        updatedSpecCount = 1;
        for (const id of res.addedNodeIds) allAdded.add(id);
        for (const id of res.removedNodeIds) allRemoved.add(id);
      }
    }
  } else {
    // Multi-spec (or createSpec): match by title if present, else append new `<Spec>` blocks.
    const baseAttrs =
      existingSpecs[0] !== undefined ? parseXmlAttributes(existingSpecs[0].header) : {};
    const appendedSnippets: string[] = [];
    const replacements = new Map<number, string>();

    for (const entry of options.specs) {
      const normTitle = entry.title?.trim().toLowerCase();
      let matchedIdx = -1;
      if (options.createSpec !== true && normTitle !== undefined && normTitle.length > 0) {
        matchedIdx = existingSpecs.findIndex(
          (sb) => (parseXmlAttributes(sb.header).title ?? "").trim().toLowerCase() === normTitle,
        );
      }
      if (matchedIdx >= 0) {
        const sb = existingSpecs[matchedIdx];
        if (sb !== undefined) {
          const res = rewriteSingleSpecBlock(sb.full, sb.header, sb.inner, sb.selfClosing, entry);
          if (res.changed) {
            replacements.set(matchedIdx, res.rebuilt);
            anyChanged = true;
            updatedSpecCount += 1;
            for (const id of res.addedNodeIds) allAdded.add(id);
            for (const id of res.removedNodeIds) allRemoved.add(id);
          }
        }
      } else {
        const inheritedClassId =
          entry.classId ??
          (baseAttrs.classId !== undefined && /^\d+$/.test(baseAttrs.classId)
            ? Number.parseInt(baseAttrs.classId, 10)
            : undefined);
        const inheritedAscId =
          entry.ascendClassId ??
          (baseAttrs.ascendClassId !== undefined && /^\d+$/.test(baseAttrs.ascendClassId)
            ? Number.parseInt(baseAttrs.ascendClassId, 10)
            : undefined);
        const snippet = renderSpecXmlSnippet({
          ...entry,
          ...(inheritedClassId !== undefined ? { classId: inheritedClassId } : {}),
          ...(inheritedAscId !== undefined ? { ascendClassId: inheritedAscId } : {}),
          treeVersion: entry.treeVersion ?? baseAttrs.treeVersion ?? "1_0",
        });
        appendedSnippets.push(snippet);
        anyChanged = true;
        addedSpecCount += 1;
        for (const id of sortedUnique([
          ...entry.shared,
          ...(entry.ws1 ?? []),
          ...(entry.ws2 ?? []),
          ...(entry.ws3 ?? []),
        ])) {
          allAdded.add(id);
        }
      }
    }

    for (let i = existingSpecs.length - 1; i >= 0; i -= 1) {
      const rep = replacements.get(i);
      const sb = existingSpecs[i];
      if (rep !== undefined && sb !== undefined) {
        treeInner = `${treeInner.slice(0, sb.start)}${rep}${treeInner.slice(sb.end)}`;
      }
    }
    if (appendedSnippets.length > 0) {
      const sep = treeInner.endsWith("\n") ? "" : "\n";
      treeInner = `${treeInner}${sep}${appendedSnippets.join("\n")}\n\t`;
    }
  }

  const totalSpecsAfter = existingSpecs.length + addedSpecCount;
  const nextActiveSpec =
    options.activeSpec !== undefined
      ? Math.max(1, Math.min(totalSpecsAfter, options.activeSpec))
      : curActiveIdx;
  const activeChanged = nextActiveSpec !== curActiveIdx;
  if (!anyChanged && !activeChanged) {
    return {
      xml,
      changed: false,
      updatedSpecCount: 0,
      addedSpecCount: 0,
      addedNodeIds: [],
      removedNodeIds: [],
      activeSpecIndex: curActiveIdx,
    };
  }

  const treeOpenEnd = treeBlock.full.indexOf(">") + 1;
  let treeOpen = treeBlock.full.slice(0, treeOpenEnd);
  if (activeChanged) {
    treeOpen = setTagAttribute(treeOpen, "activeSpec", String(nextActiveSpec));
  }
  const rebuiltTree = `${treeOpen}${treeInner}</Tree>`;
  const nextXml = `${xml.slice(0, treeBlock.start)}${rebuiltTree}${xml.slice(treeBlock.end)}`;

  return {
    xml: nextXml,
    changed: true,
    updatedSpecCount,
    addedSpecCount,
    addedNodeIds: [...allAdded].sort((a, b) => a - b),
    removedNodeIds: [...allRemoved].sort((a, b) => a - b),
    activeSpecIndex: nextActiveSpec,
  };
}
