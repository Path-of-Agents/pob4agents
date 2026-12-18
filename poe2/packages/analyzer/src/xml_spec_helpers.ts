// SPDX-License-Identifier: GPL-3.0-only
import { findXmlTagBlocks, parseXmlAttributes, setTagAttribute } from "./xml_utils.js";

/** Parse an integer CSV attribute preserving file order. */
export function parseOrderedIntCsv(raw: string | undefined): number[] {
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

/** Remove an XML tag span along with its leading indent and trailing (or leading) line break. */
export function removeTagWithIndentLine(xml: string, start: number, end: number): string {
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

/** Filter a CSV node-ID attribute in an XML open tag, recording any removed IDs. */
export function filterCsvAttrNodes(
  openTag: string,
  attrName: string,
  shouldRemove: (id: number) => boolean,
  removedOut?: Set<number>,
): string {
  const raw = parseXmlAttributes(openTag)[attrName];
  if (raw === undefined || raw.trim().length === 0) {
    return openTag;
  }
  const kept: number[] = [];
  let changed = false;
  for (const id of parseOrderedIntCsv(raw)) {
    if (shouldRemove(id)) {
      removedOut?.add(id);
      changed = true;
    } else {
      kept.push(id);
    }
  }
  return changed ? setTagAttribute(openTag, attrName, kept.join(",")) : openTag;
}

/** Prune `<Overrides>` (`<AttributeOverride>`, `<other>`, `<VariantOverride>`) matching `shouldRemove`. */
export function pruneOverridesBlock(
  specInner: string,
  shouldRemove: (id: number) => boolean,
  removedAttrOut?: Set<number>,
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
      newOpen = filterCsvAttrNodes(newOpen, "strNodes", shouldRemove, removedAttrOut);
      newOpen = filterCsvAttrNodes(newOpen, "dexNodes", shouldRemove, removedAttrOut);
      newOpen = filterCsvAttrNodes(newOpen, "intNodes", shouldRemove, removedAttrOut);
      let abInner = ab.inner;
      if (!ab.selfClosing && abInner.includes("<other")) {
        const others = findXmlTagBlocks(abInner, "other");
        for (let k = others.length - 1; k >= 0; k -= 1) {
          const ob = others[k];
          if (ob === undefined) continue;
          const rawId = parseXmlAttributes(ob.header).id;
          const numId = rawId !== undefined && /^\d+$/.test(rawId) ? Number.parseInt(rawId, 10) : 0;
          if (numId > 0 && shouldRemove(numId)) {
            removedAttrOut?.add(numId);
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
      if (numId > 0 && shouldRemove(numId)) {
        inner = removeTagWithIndentLine(inner, vb.start, vb.end);
      }
    }

    const openEnd = ov.full.indexOf(">") + 1;
    const rebuiltOv = `${ov.full.slice(0, openEnd)}${inner}</Overrides>`;
    out = `${out.slice(0, ov.start)}${rebuiltOv}${out.slice(ov.end)}`;
  }
  return out;
}

/** Prune `<Sockets>` `<Socket nodeId="..."/>` entries matching `shouldRemove`. */
export function pruneSocketsBlock(
  specInner: string,
  shouldRemove: (id: number) => boolean,
  removedSocketOut?: Set<number>,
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
      if (numId > 0 && shouldRemove(numId)) {
        removedSocketOut?.add(numId);
        inner = removeTagWithIndentLine(inner, sb.start, sb.end);
      }
    }
    const openEnd = sc.full.indexOf(">") + 1;
    const rebuilt = `${sc.full.slice(0, openEnd)}${inner}</Sockets>`;
    out = `${out.slice(0, sc.start)}${rebuilt}${out.slice(sc.end)}`;
  }
  return out;
}

/** Prune `<SocketIdURL nodeId="..."/>` entries inside an `<ItemSet>` inner string. */
export function pruneSocketIdUrls(
  itemSetInner: string,
  shouldRemove: (id: number) => boolean,
): string {
  const sockUrls = findXmlTagBlocks(itemSetInner, "SocketIdURL");
  let out = itemSetInner;
  for (let j = sockUrls.length - 1; j >= 0; j -= 1) {
    const su = sockUrls[j];
    if (su === undefined) continue;
    const rawId = parseXmlAttributes(su.header).nodeId;
    const numId = rawId !== undefined && /^\d+$/.test(rawId) ? Number.parseInt(rawId, 10) : 0;
    if (numId > 0 && shouldRemove(numId)) {
      out = removeTagWithIndentLine(out, su.start, su.end);
    }
  }
  return out;
}
