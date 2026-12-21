// SPDX-License-Identifier: GPL-3.0-only

import { decodeXmlEntities, escapeXmlText } from "@pob4agents/build-import";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import type { TreeApplySpecEntry } from "@pob4agents/schema";
import {
  pruneOverridesBlock,
  pruneSocketsBlock,
  removeTagWithIndentLine,
} from "./xml_spec_helpers.js";
import {
  findFirstXmlTag,
  findXmlTagBlocks,
  parseIntCsvSet,
  parseXmlAttributes,
  setTagAttribute,
} from "./xml_utils.js";

function sortedUnique(ids: readonly number[] | undefined): number[] {
  const out = new Set<number>();
  for (const id of ids ?? []) {
    if (Number.isInteger(id) && id > 0) out.add(id);
  }
  return [...out].sort((a, b) => a - b);
}

function pruneSpecChildrenToAllocated(specInner: string, keep: ReadonlySet<number>): string {
  const shouldRemove = (id: number): boolean => !keep.has(id);
  return pruneSocketsBlock(pruneOverridesBlock(specInner, shouldRemove), shouldRemove);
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
    let out = specInner;
    // Remove trailing duplicates in reverse order first so `first.start`/`first.end` offsets stay exact.
    for (let i = blocks.length - 1; i >= 1; i -= 1) {
      const dup = blocks[i];
      if (dup !== undefined) out = removeTagWithIndentLine(out, dup.start, dup.end);
    }
    const openEnd = first.full.indexOf(">") + 1;
    const nextOpen = setTagAttribute(first.full.slice(0, openEnd), "nodes", csv);
    const rebuilt = first.selfClosing ? nextOpen : `${nextOpen}${first.inner}</${tagName}>`;
    return `${out.slice(0, first.start)}${rebuilt}${out.slice(first.end)}`;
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
    attrs.push(`title="${escapeXmlText(spec.title.trim())}"`);
  }
  attrs.push(`treeVersion="${escapeXmlText(spec.treeVersion ?? "1_0")}"`);
  if (spec.classId !== undefined) {
    attrs.push(`classId="${spec.classId}"`);
    attrs.push(`classInternalId="${spec.classId}"`);
  }
  if (spec.ascendClassId !== undefined) {
    attrs.push(`ascendClassId="${spec.ascendClassId}"`);
  }
  attrs.push(`secondaryAscendClassId="nil"`);
  if (spec.ascendancyInternalId !== undefined) {
    attrs.push(`ascendancyInternalId="${escapeXmlText(spec.ascendancyInternalId)}"`);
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
  ignoreStartNodeIds?: ReadonlySet<number>,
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
  const isIgnoredStart = (id: number): boolean => ignoreStartNodeIds?.has(id) === true;
  const sameMainSet = (a: ReadonlySet<number>, b: readonly number[]): boolean => {
    if (ignoreStartNodeIds === undefined || ignoreStartNodeIds.size === 0) {
      return sameSet(a, b);
    }
    let effPrevCount = 0;
    for (const id of a) {
      if (!isIgnoredStart(id)) {
        if (!nextAllSet.has(id)) return false;
        effPrevCount += 1;
      }
    }
    let effNextCount = 0;
    for (const id of b) {
      if (!isIgnoredStart(id)) {
        if (!a.has(id)) return false;
        effNextCount += 1;
      }
    }
    return effPrevCount === effNextCount;
  };

  const titleChanged =
    entry.title !== undefined &&
    entry.title.trim().length > 0 &&
    decodeXmlEntities(prevAttrs.title ?? "").trim() !== entry.title.trim();
  const classChanged =
    entry.classId !== undefined &&
    ((prevAttrs.classId ?? "") !== String(entry.classId) ||
      (prevAttrs.classInternalId !== undefined &&
        prevAttrs.classInternalId !== String(entry.classId)));
  const ascChanged =
    entry.ascendClassId !== undefined &&
    (prevAttrs.ascendClassId ?? "") !== String(entry.ascendClassId);
  const ascInternalChanged =
    entry.ascendancyInternalId !== undefined &&
    decodeXmlEntities(prevAttrs.ascendancyInternalId ?? "") !== entry.ascendancyInternalId;
  const treeVersionChanged =
    entry.treeVersion !== undefined &&
    entry.treeVersion.trim().length > 0 &&
    decodeXmlEntities(prevAttrs.treeVersion ?? "").trim() !== entry.treeVersion.trim();

  const nodesChanged =
    !sameMainSet(prevNodes, nextAll) ||
    !sameSet(prevWs1, ws1) ||
    !sameSet(prevWs2, ws2) ||
    !sameSet(prevWs3, ws3);

  const addedNodeIds = nextAll.filter((id) => !prevNodes.has(id) && !isIgnoredStart(id));
  const removedNodeIds = [...prevNodes]
    .filter((id) => !nextAllSet.has(id) && !isIgnoredStart(id))
    .sort((a, b) => a - b);

  if (
    !nodesChanged &&
    !titleChanged &&
    !classChanged &&
    !ascChanged &&
    !ascInternalChanged &&
    !treeVersionChanged
  ) {
    return { rebuilt: specFull, changed: false, addedNodeIds: [], removedNodeIds: [] };
  }

  const openEnd = specFull.indexOf(">") + 1;
  let openTag = specSelfClosing ? `${specFull.slice(0, openEnd - 2)}>` : specFull.slice(0, openEnd);
  openTag = setTagAttribute(openTag, "nodes", nextAll.join(","));
  if (entry.title !== undefined && entry.title.trim().length > 0) {
    openTag = setTagAttribute(openTag, "title", escapeXmlText(entry.title.trim()));
  }
  if (entry.classId !== undefined) {
    openTag = setTagAttribute(openTag, "classId", String(entry.classId));
    openTag = setTagAttribute(openTag, "classInternalId", String(entry.classId));
  }
  if (entry.ascendClassId !== undefined) {
    openTag = setTagAttribute(openTag, "ascendClassId", String(entry.ascendClassId));
  }
  if (entry.ascendancyInternalId !== undefined) {
    openTag = setTagAttribute(
      openTag,
      "ascendancyInternalId",
      escapeXmlText(entry.ascendancyInternalId),
    );
  }
  if (entry.treeVersion !== undefined && entry.treeVersion.trim().length > 0) {
    openTag = setTagAttribute(openTag, "treeVersion", escapeXmlText(entry.treeVersion.trim()));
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
  readonly ignoreStartNodeIds?: ReadonlySet<number> | undefined;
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

function applyMultiSpecsToTreeInner(params: {
  readonly treeInner: string;
  readonly existingSpecs: ReturnType<typeof findXmlTagBlocks>;
  readonly specs: readonly TreeApplySpecEntry[];
  readonly createSpec: boolean;
  readonly ignoreStartNodeIds?: ReadonlySet<number> | undefined;
}): {
  readonly treeInner: string;
  readonly anyChanged: boolean;
  readonly updatedSpecCount: number;
  readonly addedSpecCount: number;
  readonly addedIds: readonly number[];
  readonly removedIds: readonly number[];
} {
  const { existingSpecs, specs, createSpec } = params;
  const baseAttrs =
    existingSpecs[0] !== undefined ? parseXmlAttributes(existingSpecs[0].header) : {};
  const appendedSnippets: string[] = [];
  const replacements = new Map<number, string>();
  let anyChanged = false;
  let updatedSpecCount = 0;
  let addedSpecCount = 0;
  const allAdded = new Set<number>();
  const allRemoved = new Set<number>();

  for (const entry of specs) {
    const normTitle = entry.title?.trim().toLowerCase();
    let matchedIdx = -1;
    if (!createSpec && normTitle !== undefined && normTitle.length > 0) {
      matchedIdx = existingSpecs.findIndex(
        (sb) =>
          decodeXmlEntities(parseXmlAttributes(sb.header).title ?? "")
            .trim()
            .toLowerCase() === normTitle,
      );
    }
    if (matchedIdx >= 0) {
      const sb = existingSpecs[matchedIdx];
      if (sb !== undefined) {
        const res = rewriteSingleSpecBlock(
          sb.full,
          sb.header,
          sb.inner,
          sb.selfClosing,
          entry,
          params.ignoreStartNodeIds,
        );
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

  let outInner = params.treeInner;
  for (let i = existingSpecs.length - 1; i >= 0; i -= 1) {
    const rep = replacements.get(i);
    const sb = existingSpecs[i];
    if (rep !== undefined && sb !== undefined) {
      outInner = `${outInner.slice(0, sb.start)}${rep}${outInner.slice(sb.end)}`;
    }
  }
  if (appendedSnippets.length > 0) {
    const sep = outInner.endsWith("\n") ? "" : "\n";
    outInner = `${outInner}${sep}${appendedSnippets.join("\n")}\n\t`;
  }
  return {
    treeInner: outInner,
    anyChanged,
    updatedSpecCount,
    addedSpecCount,
    addedIds: [...allAdded],
    removedIds: [...allRemoved],
  };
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
  if (options.specIndex !== undefined && options.createSpec === true) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot combine specIndex with createSpec=true.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (options.specIndex !== undefined && options.specs.length > 1) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot combine specIndex with multi-spec batch updates (match specs by title or omit --spec-index).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (options.specs.length > 1 && options.createSpec !== true) {
    for (let idx = 0; idx < options.specs.length; idx += 1) {
      const title = options.specs[idx]?.title?.trim() ?? "";
      if (title.length === 0) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Multi-spec batch entry #${idx + 1} is missing a non-empty title (required for idempotent spec matching unless createSpec=true).`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
    }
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
  if (
    options.specIndex !== undefined &&
    (options.specIndex < 1 || options.specIndex > existingSpecs.length)
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `specIndex ${options.specIndex} is out of range (build has ${existingSpecs.length} spec(s)).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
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
        options.ignoreStartNodeIds,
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
    const multiRes = applyMultiSpecsToTreeInner({
      treeInner,
      existingSpecs,
      specs: options.specs,
      createSpec: options.createSpec === true,
      ...(options.ignoreStartNodeIds !== undefined
        ? { ignoreStartNodeIds: options.ignoreStartNodeIds }
        : {}),
    });
    treeInner = multiRes.treeInner;
    anyChanged = multiRes.anyChanged;
    updatedSpecCount = multiRes.updatedSpecCount;
    addedSpecCount = multiRes.addedSpecCount;
    for (const id of multiRes.addedIds) allAdded.add(id);
    for (const id of multiRes.removedIds) allRemoved.add(id);
  }

  const totalSpecsAfter = Math.max(1, existingSpecs.length + addedSpecCount);
  const clampedCurrent = Math.max(1, Math.min(totalSpecsAfter, curActiveIdx));
  const nextActiveSpec =
    options.activeSpec !== undefined
      ? Math.max(1, Math.min(totalSpecsAfter, options.activeSpec))
      : clampedCurrent;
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
