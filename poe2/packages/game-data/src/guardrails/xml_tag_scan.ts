// SPDX-License-Identifier: GPL-3.0-only
import { toAsciiLower } from "@pob4agents/core";

export interface XmlTagScanOptions {
  readonly caseInsensitive?: boolean | undefined;
}

export interface XmlScannedOpenTag {
  readonly full: string;
  readonly header: string;
  readonly start: number;
  readonly end: number;
  readonly selfClosing: boolean;
}

export interface XmlScannedTagBlock {
  readonly full: string;
  readonly openTag: string;
  readonly closeTag: string;
  readonly header: string;
  readonly inner: string;
  readonly start: number;
  readonly end: number;
  readonly selfClosing: boolean;
}

function isAsciiWs(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function isXmlTagNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isXmlTagNameCont(code: number): boolean {
  return isXmlTagNameStart(code) || (code >= 48 && code <= 57) || code === 58 || code === 45;
}

function isXmlTagBoundary(xml: string, idx: number): boolean {
  if (idx >= xml.length) {
    return true;
  }
  const code = xml.charCodeAt(idx);
  return isAsciiWs(code) || code === 47 || code === 62;
}

function matchesTagNameAt(
  xml: string,
  offset: number,
  tagName: string,
  caseInsensitive: boolean,
): boolean {
  if (offset + tagName.length > xml.length) {
    return false;
  }
  if (!caseInsensitive) {
    return xml.startsWith(tagName, offset);
  }
  for (let i = 0; i < tagName.length; i += 1) {
    const a = xml.charCodeAt(offset + i);
    const b = tagName.charCodeAt(i);
    const la = a >= 65 && a <= 90 ? a + 32 : a;
    const lb = b >= 65 && b <= 90 ? b + 32 : b;
    if (la !== lb) {
      return false;
    }
  }
  return true;
}

function findNotesCloseEnd(xml: string, from: number): number {
  const len = xml.length;
  let pos = from;
  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) {
      return len;
    }
    let cur = lt + 1;
    while (cur < len && isAsciiWs(xml.charCodeAt(cur))) {
      cur += 1;
    }
    if (cur < len && xml.charCodeAt(cur) === 47) {
      cur += 1;
      while (cur < len && isAsciiWs(xml.charCodeAt(cur))) {
        cur += 1;
      }
      if (matchesTagNameAt(xml, cur, "notes", true)) {
        let end = cur + 5;
        while (end < len && isAsciiWs(xml.charCodeAt(end))) {
          end += 1;
        }
        if (end < len && xml.charCodeAt(end) === 62) {
          return end + 1;
        }
      }
    }
    pos = lt + 1;
  }
  return len;
}

/**
 * Locate the exclusive end offset (index right after `>`) of an XML tag starting at `openStart`,
 * linearly ignoring any `>` that appears inside single- or double-quoted attribute values.
 */
export function findXmlOpenTagEnd(xml: string, openStart = 0): number {
  const len = xml.length;
  let quote: 0 | 34 | 39 = 0;
  for (let i = openStart + 1; i < len; i += 1) {
    const code = xml.charCodeAt(i);
    if (quote !== 0) {
      if (code === quote) {
        quote = 0;
      }
      continue;
    }
    if (code === 34 || code === 39) {
      quote = code;
    } else if (code === 62) {
      return i + 1;
    }
  }
  return -1;
}

/**
 * Linear O(n) XML attribute normalizer for PoB2 `lua/xml.lua`:
 * escapes bare `>` characters inside single- or double-quoted attribute values of XML
 * open/self-closing tags as `&gt;` while preserving comments (`<!--...-->`),
 * `<![CDATA[...]]>`, `<Notes>...</Notes>` bodies, and already-escaped `&gt;`.
 */
export function escapeQuotedGtInXmlTags(xml: string): string {
  if (!xml.includes(">") || (!xml.includes('"') && !xml.includes("'"))) {
    return xml;
  }
  const len = xml.length;
  let chunks: string[] | null = null;
  let lastEmit = 0;
  let pos = 0;

  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) {
      break;
    }
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) {
        break;
      }
      pos = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) {
        break;
      }
      pos = end + 3;
      continue;
    }
    const nextCode = lt + 1 < len ? xml.charCodeAt(lt + 1) : -1;
    if (nextCode === 63) {
      // Processing instruction `<?...?>`
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) {
        break;
      }
      pos = end + 2;
      continue;
    }
    if (nextCode === 47) {
      // Closing tag `</...>`
      const end = xml.indexOf(">", lt + 2);
      if (end < 0) {
        break;
      }
      pos = end + 1;
      continue;
    }
    if (nextCode === 33) {
      // Declaration `<!...>`
      const end = findXmlOpenTagEnd(xml, lt);
      if (end < 0) {
        break;
      }
      pos = end;
      continue;
    }
    if (!isXmlTagNameStart(nextCode)) {
      pos = lt + 1;
      continue;
    }

    let nameEnd = lt + 2;
    while (nameEnd < len && isXmlTagNameCont(xml.charCodeAt(nameEnd))) {
      nameEnd += 1;
    }
    if (!isXmlTagBoundary(xml, nameEnd)) {
      pos = lt + 1;
      continue;
    }

    const tagNameLower = toAsciiLower(xml.slice(lt + 1, nameEnd));
    let quote: 0 | 34 | 39 = 0;
    let tagEnd = -1;
    let gtPositions: number[] | null = null;
    for (let j = nameEnd; j < len; j += 1) {
      const code = xml.charCodeAt(j);
      if (quote !== 0) {
        if (code === quote) {
          quote = 0;
        } else if (code === 62) {
          if (gtPositions === null) {
            gtPositions = [];
          }
          gtPositions.push(j);
        }
        continue;
      }
      if (code === 34 || code === 39) {
        quote = code;
      } else if (code === 62) {
        tagEnd = j + 1;
        break;
      }
    }

    if (tagEnd < 0) {
      break;
    }
    if (gtPositions !== null) {
      if (chunks === null) {
        chunks = [];
      }
      for (const gtIdx of gtPositions) {
        chunks.push(xml.slice(lastEmit, gtIdx), "&gt;");
        lastEmit = gtIdx + 1;
      }
    }
    const selfClosing = tagEnd >= lt + 2 && xml.charCodeAt(tagEnd - 2) === 47;
    if (tagNameLower === "notes" && !selfClosing) {
      pos = findNotesCloseEnd(xml, tagEnd);
    } else {
      pos = tagEnd;
    }
  }

  if (chunks === null) {
    return xml;
  }
  chunks.push(xml.slice(lastEmit));
  return chunks.join("");
}

interface ScannedXmlTagToken {
  readonly isClose: boolean;
  readonly start: number;
  readonly end: number;
  readonly header: string;
  readonly selfClosing: boolean;
}

function scanNextXmlTagToken(
  xml: string,
  tagName: string,
  from: number,
  caseInsensitive: boolean,
): ScannedXmlTagToken | null {
  const len = xml.length;
  const tagLen = tagName.length;
  let pos = from;
  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) {
      return null;
    }
    if (xml.startsWith("<!--", lt)) {
      const commentEnd = xml.indexOf("-->", lt + 4);
      if (commentEnd < 0) {
        return null;
      }
      pos = commentEnd + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const cdataEnd = xml.indexOf("]]>", lt + 9);
      if (cdataEnd < 0) {
        return null;
      }
      pos = cdataEnd + 3;
      continue;
    }
    let cur = lt + 1;
    while (cur < len && isAsciiWs(xml.charCodeAt(cur))) {
      cur += 1;
    }
    const isClose = cur < len && xml.charCodeAt(cur) === 47;
    if (isClose) {
      cur += 1;
      while (cur < len && isAsciiWs(xml.charCodeAt(cur))) {
        cur += 1;
      }
    }
    if (
      cur + tagLen <= len &&
      matchesTagNameAt(xml, cur, tagName, caseInsensitive) &&
      isXmlTagBoundary(xml, cur + tagLen)
    ) {
      const end = findXmlOpenTagEnd(xml, lt);
      if (end < 0) {
        return null;
      }
      if (isClose) {
        return { isClose: true, start: lt, end, header: "", selfClosing: false };
      }
      const selfClosing = end >= lt + 2 && xml.charCodeAt(end - 2) === 47;
      const headerEnd = selfClosing ? end - 2 : end - 1;
      const header = xml.slice(cur + tagLen, headerEnd);
      return { isClose: false, start: lt, end, header, selfClosing };
    }
    pos = lt + 1;
  }
  return null;
}

/**
 * Linear O(n) quote-aware scan for all opening/self-closing tags matching `tagName`,
 * skipping XML comments and CDATA sections.
 */
export function scanXmlOpenTags(
  xml: string,
  tagName: string,
  options?: XmlTagScanOptions,
): XmlScannedOpenTag[] {
  const caseInsensitive = options?.caseInsensitive === true;
  const out: XmlScannedOpenTag[] = [];
  let pos = 0;
  while (pos < xml.length) {
    const tok = scanNextXmlTagToken(xml, tagName, pos, caseInsensitive);
    if (tok === null) {
      break;
    }
    pos = tok.end;
    if (tok.isClose) {
      continue;
    }
    out.push({
      full: xml.slice(tok.start, tok.end),
      header: tok.header,
      start: tok.start,
      end: tok.end,
      selfClosing: tok.selfClosing,
    });
  }
  return out;
}

/**
 * Linear O(n) quote-aware scan for balanced `<TagName ...>...</TagName>` and `<TagName .../>`
 * blocks matching `tagName`, skipping XML comments and CDATA sections.
 */
export function scanXmlTagBlocks(
  xml: string,
  tagName: string,
  options?: XmlTagScanOptions,
): XmlScannedTagBlock[] {
  const caseInsensitive = options?.caseInsensitive === true;
  const out: XmlScannedTagBlock[] = [];
  let pos = 0;

  while (pos < xml.length) {
    const openTok = scanNextXmlTagToken(xml, tagName, pos, caseInsensitive);
    if (openTok === null) {
      break;
    }
    if (openTok.isClose) {
      pos = openTok.end;
      continue;
    }
    const openTag = xml.slice(openTok.start, openTok.end);
    if (openTok.selfClosing) {
      out.push({
        full: openTag,
        openTag,
        closeTag: "",
        header: openTok.header,
        inner: "",
        start: openTok.start,
        end: openTok.end,
        selfClosing: true,
      });
      pos = openTok.end;
      continue;
    }

    let depth = 1;
    let closeStart = -1;
    let closeEnd = -1;
    let scanPos = openTok.end;

    while (depth > 0) {
      const tok = scanNextXmlTagToken(xml, tagName, scanPos, caseInsensitive);
      if (tok === null) {
        break;
      }
      scanPos = tok.end;
      if (tok.isClose) {
        depth -= 1;
        if (depth === 0) {
          closeStart = tok.start;
          closeEnd = tok.end;
          break;
        }
      } else if (!tok.selfClosing) {
        depth += 1;
      }
    }

    if (closeEnd < 0) {
      break;
    }
    out.push({
      full: xml.slice(openTok.start, closeEnd),
      openTag,
      closeTag: xml.slice(closeStart, closeEnd),
      header: openTok.header,
      inner: xml.slice(openTok.end, closeStart),
      start: openTok.start,
      end: closeEnd,
      selfClosing: false,
    });
    pos = closeEnd;
  }

  return out;
}

/**
 * Linear O(n) quote-aware attribute reader for an XML open-tag header string.
 * Skips quoted values of preceding attributes so nested `attr="..."` text inside another
 * attribute's quotes never false-matches.
 */
export function readXmlTagAttr(header: string, targetName: string): string | undefined {
  const targetLow = targetName.toLowerCase();
  const len = header.length;
  let i = 0;
  while (i < len) {
    while (i < len && /\s/.test(header.charAt(i))) {
      i += 1;
    }
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(header.charAt(i))) {
      i += 1;
    }
    const name = header.slice(nameStart, i);
    while (i < len && /\s/.test(header.charAt(i))) {
      i += 1;
    }
    if (i >= len || header.charCodeAt(i) !== 61) {
      if (i === nameStart) {
        i += 1;
      }
      continue;
    }
    i += 1;
    while (i < len && /\s/.test(header.charAt(i))) {
      i += 1;
    }
    const q = header.charCodeAt(i);
    if (q !== 34 && q !== 39) {
      continue;
    }
    const valStart = i + 1;
    const valEnd = header.indexOf(q === 34 ? '"' : "'", valStart);
    if (valEnd < 0) {
      return undefined;
    }
    if (name.toLowerCase() === targetLow) {
      return header.slice(valStart, valEnd);
    }
    i = valEnd + 1;
  }
  return undefined;
}
