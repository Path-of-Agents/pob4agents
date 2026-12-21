// SPDX-License-Identifier: GPL-3.0-only

import { decodeXmlEntities } from "@pob4agents/build-import";
import { isPrototypePollutionKey, isRecord } from "@pob4agents/core";

const INT_TOKEN_RE = /\d+/g;
const BARE_AMP_RE = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g;

interface XmlAttributeSpan {
  readonly key: string;
  readonly value: string;
  readonly leadingWsStart: number;
  readonly quoteStart: number;
  readonly attrEnd: number;
}

function isXmlAttrNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isXmlAttrNameCont(code: number): boolean {
  return isXmlAttrNameStart(code) || (code >= 48 && code <= 57) || code === 58 || code === 45;
}

export interface ParsedXmlTreeSpec {
  readonly level: number | null;
  readonly treeVersion: string | null;
  readonly nodes: ReadonlySet<number>;
  readonly ws1: ReadonlySet<number>;
  readonly ws2: ReadonlySet<number>;
  readonly ws3: ReadonlySet<number>;
}

export function parseIntCsvSet(raw: string | undefined): Set<number> {
  const out = new Set<number>();
  if (!raw) {
    return out;
  }
  for (const m of raw.matchAll(INT_TOKEN_RE)) {
    const val = Number.parseInt(m[0], 10);
    if (Number.isFinite(val)) {
      out.add(val);
    }
  }
  return out;
}

function scanXmlAttributeSpans(text: string): XmlAttributeSpan[] {
  const spans: XmlAttributeSpan[] = [];
  const len = text.length;
  let i = 0;
  let endLimit = len;

  if (text.startsWith("<")) {
    i = 1;
    while (
      i < len &&
      !/\s/.test(text.charAt(i)) &&
      text.charAt(i) !== ">" &&
      text.charAt(i) !== "/"
    ) {
      i += 1;
    }
    if (text.endsWith("/>")) {
      endLimit = len - 2;
    } else if (text.endsWith(">")) {
      endLimit = len - 1;
    }
  }

  while (i < endLimit) {
    const wsStart = i;
    while (i < endLimit && /\s/.test(text.charAt(i))) {
      i += 1;
    }
    if (i >= endLimit) {
      break;
    }
    if (!isXmlAttrNameStart(text.charCodeAt(i))) {
      i += 1;
      continue;
    }
    const keyStart = i;
    i += 1;
    while (i < endLimit && isXmlAttrNameCont(text.charCodeAt(i))) {
      i += 1;
    }
    const keyEnd = i;
    let j = i;
    while (j < endLimit && /\s/.test(text.charAt(j))) {
      j += 1;
    }
    if (j >= endLimit || text.charCodeAt(j) !== 61) {
      i = j;
      continue;
    }
    j += 1;
    while (j < endLimit && /\s/.test(text.charAt(j))) {
      j += 1;
    }
    if (j >= endLimit) {
      i = j;
      continue;
    }
    const quoteCode = text.charCodeAt(j);
    if (quoteCode !== 34 && quoteCode !== 39) {
      i = j;
      continue;
    }
    const quoteChar = quoteCode === 34 ? '"' : "'";
    const qEnd = text.indexOf(quoteChar, j + 1);
    if (qEnd < 0 || qEnd >= endLimit) {
      break;
    }
    spans.push({
      key: text.slice(keyStart, keyEnd),
      value: text.slice(j + 1, qEnd),
      leadingWsStart: wsStart,
      quoteStart: j,
      attrEnd: qEnd + 1,
    });
    i = qEnd + 1;
  }
  return spans;
}

export function parseXmlAttributes(openTagHeader: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  Object.setPrototypeOf(attrs, null);
  for (const span of scanXmlAttributeSpans(openTagHeader)) {
    if (!isPrototypePollutionKey(span.key)) {
      attrs[span.key] = span.value;
    }
  }
  return attrs;
}

export interface XmlTagBlock {
  readonly full: string;
  readonly header: string;
  readonly inner: string;
  readonly start: number;
  readonly end: number;
  readonly selfClosing: boolean;
}

export function findXmlTagBlocks(xml: string, tagName: string): XmlTagBlock[] {
  const out: XmlTagBlock[] = [];
  const openRe = new RegExp(`<${tagName}\\b([^>]*?)(\\/?)>`, "g");
  let pos = 0;

  while (pos < xml.length) {
    openRe.lastIndex = pos;
    const m = openRe.exec(xml);
    if (m === null) {
      break;
    }
    const start = m.index;
    const header = m[1] ?? "";
    const selfClosing = m[2] === "/";
    const openEnd = openRe.lastIndex;

    if (selfClosing) {
      out.push({
        full: xml.slice(start, openEnd),
        header,
        inner: "",
        start,
        end: openEnd,
        selfClosing: true,
      });
      pos = openEnd;
      continue;
    }

    const nestedRe = new RegExp(`<(\\/?)${tagName}\\b[^>]*?(\\/?)>`, "g");
    nestedRe.lastIndex = openEnd;
    let depth = 1;
    let closeStart = -1;
    let closeEnd = -1;

    while (depth > 0) {
      const nm = nestedRe.exec(xml);
      if (nm === null) {
        break;
      }
      const isClose = nm[1] === "/";
      const isSelf = nm[2] === "/";
      if (isClose) {
        depth -= 1;
        if (depth === 0) {
          closeStart = nm.index;
          closeEnd = nestedRe.lastIndex;
          break;
        }
      } else if (!isSelf) {
        depth += 1;
      }
    }

    if (closeEnd < 0) {
      break;
    }
    out.push({
      full: xml.slice(start, closeEnd),
      header,
      inner: xml.slice(openEnd, closeStart),
      start,
      end: closeEnd,
      selfClosing: false,
    });
    pos = closeEnd;
  }

  return out;
}

export function findFirstXmlTag(xml: string, tagName: string): XmlTagBlock | null {
  return findXmlTagBlocks(xml, tagName)[0] ?? null;
}

export function extractConfigValuesFromSections(
  configPayload: Readonly<Record<string, unknown>>,
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const sections = configPayload.sections;
  if (!Array.isArray(sections)) {
    return out;
  }
  for (const sec of sections) {
    if (!isRecord(sec) || !Array.isArray(sec.items)) {
      continue;
    }
    for (const item of sec.items) {
      if (!isRecord(item) || typeof item.var !== "string") {
        continue;
      }
      const varName = item.var.trim();
      if (
        varName.length === 0 ||
        isPrototypePollutionKey(varName) ||
        !Object.hasOwn(item, "value") ||
        item.value === undefined
      ) {
        continue;
      }
      out.set(varName, item.value);
    }
  }
  return out;
}

export function parseActiveConfigSetInputsFromXml(
  xmlText: string,
  activeConfigSetId?: number | string | null,
): Map<string, boolean | number | string> {
  const out = new Map<string, boolean | number | string>();
  if (!xmlText?.includes("<Config")) {
    return out;
  }
  const configBlock = findFirstXmlTag(xmlText, "Config");
  if (configBlock === null) {
    return out;
  }
  const configAttrs = parseXmlAttributes(configBlock.header);
  const targetId =
    activeConfigSetId !== undefined && activeConfigSetId !== null
      ? String(activeConfigSetId).trim()
      : (configAttrs.activeConfigSet ?? "1").trim();

  const configSets = findXmlTagBlocks(configBlock.inner, "ConfigSet");
  const chosenSet =
    configSets.find((cs) => (parseXmlAttributes(cs.header).id ?? "").trim() === targetId) ??
    configSets[0];
  const containerXml = chosenSet !== undefined ? chosenSet.inner : configBlock.inner;

  for (const inp of findXmlTagBlocks(containerXml, "Input")) {
    const attrs = parseXmlAttributes(inp.header);
    const rawName = attrs.name;
    if (rawName === undefined) {
      continue;
    }
    const name = decodeXmlEntities(rawName).trim();
    if (name.length === 0 || isPrototypePollutionKey(name)) {
      continue;
    }
    if (attrs.boolean !== undefined) {
      out.set(name, attrs.boolean.trim().toLowerCase() === "true");
    } else if (attrs.number !== undefined) {
      const rawNum = attrs.number.trim();
      if (rawNum.length > 0) {
        const parsed = Number(rawNum);
        if (Number.isFinite(parsed)) {
          out.set(name, parsed);
        }
      }
    } else if (attrs.string !== undefined) {
      out.set(name, decodeXmlEntities(attrs.string));
    }
  }
  return out;
}

export function parseActiveTreeSpecFromXml(xmlText: string): ParsedXmlTreeSpec {
  const empty: ParsedXmlTreeSpec = {
    level: null,
    treeVersion: null,
    nodes: new Set(),
    ws1: new Set(),
    ws2: new Set(),
    ws3: new Set(),
  };
  if (!xmlText?.trimStart().startsWith("<")) {
    return empty;
  }

  let level: number | null = null;
  const buildBlock = findFirstXmlTag(xmlText, "Build");
  if (buildBlock !== null) {
    const rawLv = (parseXmlAttributes(buildBlock.header).level ?? "").trim();
    if (/^\d+$/.test(rawLv)) {
      level = Number.parseInt(rawLv, 10);
    }
  }

  const treeBlock = findFirstXmlTag(xmlText, "Tree");
  if (treeBlock === null) {
    return { ...empty, level };
  }
  const specs = findXmlTagBlocks(treeBlock.inner, "Spec");
  if (specs.length === 0) {
    return { ...empty, level };
  }

  const rawActive = (parseXmlAttributes(treeBlock.header).activeSpec ?? "1").trim();
  const activeIdx = /^\d+$/.test(rawActive) ? Number.parseInt(rawActive, 10) : 1;
  const chosen = activeIdx >= 1 && activeIdx <= specs.length ? specs[activeIdx - 1] : specs[0];
  if (chosen === undefined) {
    return { ...empty, level };
  }

  const specAttrs = parseXmlAttributes(chosen.header);
  const treeVersion = (specAttrs.treeVersion ?? "").trim() || null;
  const ws1Block = findFirstXmlTag(chosen.inner, "WeaponSet1");
  const ws2Block = findFirstXmlTag(chosen.inner, "WeaponSet2");
  const ws3Block = findFirstXmlTag(chosen.inner, "WeaponSet3");
  const ws1 = parseIntCsvSet(
    ws1Block !== null ? parseXmlAttributes(ws1Block.header).nodes : undefined,
  );
  const ws2 = parseIntCsvSet(
    ws2Block !== null ? parseXmlAttributes(ws2Block.header).nodes : undefined,
  );
  const ws3 = parseIntCsvSet(
    ws3Block !== null ? parseXmlAttributes(ws3Block.header).nodes : undefined,
  );
  const baseNodes = parseIntCsvSet(specAttrs.nodes);

  const allNodes = new Set<number>(baseNodes);
  for (const n of ws1) allNodes.add(n);
  for (const n of ws2) allNodes.add(n);
  for (const n of ws3) allNodes.add(n);

  return { level, treeVersion, nodes: allNodes, ws1, ws2, ws3 };
}

function escapeXmlAttrForDoubleQuotes(raw: string): string {
  return raw
    .replace(BARE_AMP_RE, "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function setTagAttribute(openTag: string, attrName: string, attrValue: string): string {
  const encoded = escapeXmlAttrForDoubleQuotes(attrValue);
  for (const span of scanXmlAttributeSpans(openTag)) {
    if (span.key === attrName) {
      return `${openTag.slice(0, span.quoteStart)}"${encoded}"${openTag.slice(span.attrEnd)}`;
    }
  }
  const closePos = openTag.endsWith("/>") ? openTag.length - 2 : openTag.length - 1;
  return `${openTag.slice(0, closePos)} ${attrName}="${encoded}"${openTag.slice(closePos)}`;
}

export function removeTagAttribute(openTag: string, attrName: string): string {
  for (const span of scanXmlAttributeSpans(openTag)) {
    if (span.key === attrName) {
      return `${openTag.slice(0, span.leadingWsStart)}${openTag.slice(span.attrEnd)}`;
    }
  }
  return openTag;
}
