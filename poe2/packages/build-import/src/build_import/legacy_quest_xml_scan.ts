// SPDX-License-Identifier: GPL-3.0-only

export interface XmlTagSpan {
  readonly start: number;
  readonly end: number;
  readonly attrsStart: number;
  readonly attrsEnd: number;
  readonly isSelfClosing: boolean;
}

export interface XmlBlockSpan extends XmlTagSpan {
  readonly bodyStart: number;
  readonly bodyEnd: number;
}

export interface XmlTextEdit {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

/**
 * Equal-length ASCII-only lowercase (`A-Z` -> `a-z`), preserving every UTF-16 offset 1:1.
 * Unlike `String.prototype.toLowerCase()`, Unicode characters such as `İ` (U+0130 -> `i\u0307`)
 * never expand and shift subsequent indices.
 */
export function asciiLowerSegment(text: string): string {
  return text.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
}

/**
 * Equal-length O(n) comment-masked ASCII-lowercase projection of `xml`.
 * Replacing `<!-- ... -->` with spaces preserves every UTF-16 offset 1:1 while
 * preventing spliced or commented-out XML tags from ever matching.
 */
export function maskXmlCommentsAsciiLower(xml: string): string {
  if (!xml.includes("<!--")) {
    return asciiLowerSegment(xml);
  }
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const open = xml.indexOf("<!--", cursor);
    if (open < 0) {
      parts.push(asciiLowerSegment(xml.slice(cursor)));
      break;
    }
    if (open > cursor) {
      parts.push(asciiLowerSegment(xml.slice(cursor, open)));
    }
    const close = xml.indexOf("-->", open + 4);
    if (close < 0) {
      parts.push(" ".repeat(xml.length - open));
      break;
    }
    parts.push(" ".repeat(close + 3 - open));
    cursor = close + 3;
  }
  return parts.join("");
}

function isXmlWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function isXmlTagBoundary(code: number): boolean {
  return isXmlWhitespace(code) || code === 62 || code === 47;
}

function skipWhitespace(text: string, pos: number, limit: number): number {
  let i = pos;
  while (i < limit && isXmlWhitespace(text.charCodeAt(i))) {
    i += 1;
  }
  return i;
}

function findTagClose(text: string, from: number, limit: number): number {
  let quote = 0;
  for (let i = from; i < limit; i += 1) {
    const ch = text.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) {
        quote = 0;
      }
      continue;
    }
    if (ch === 34 || ch === 39) {
      quote = ch;
    } else if (ch === 62) {
      return i;
    }
  }
  return -1;
}

function findSelfClosingSlash(text: string, attrsStart: number, closePos: number): number {
  let i = closePos - 1;
  while (i >= attrsStart && isXmlWhitespace(text.charCodeAt(i))) {
    i -= 1;
  }
  return i >= attrsStart && text.charCodeAt(i) === 47 ? i : -1;
}

function findClosingTag(
  maskedLower: string,
  tagNameLower: string,
  searchStart: number,
  rangeEnd: number,
): { readonly start: number; readonly end: number } | null {
  let cursor = searchStart;
  while (cursor < rangeEnd) {
    const lt = maskedLower.indexOf("</", cursor);
    if (lt < 0 || lt >= rangeEnd) {
      return null;
    }
    const nameStart = skipWhitespace(maskedLower, lt + 2, rangeEnd);
    const nameEnd = nameStart + tagNameLower.length;
    if (nameEnd <= rangeEnd && maskedLower.startsWith(tagNameLower, nameStart)) {
      const gtPos = skipWhitespace(maskedLower, nameEnd, rangeEnd);
      if (gtPos < rangeEnd && maskedLower.charCodeAt(gtPos) === 62) {
        return { start: lt, end: gtPos + 1 };
      }
    }
    cursor = lt + 2;
  }
  return null;
}

/**
 * Resolve the full removal end offset of a leaf XML element within `[openTag.start, searchLimit)`.
 * Returns `openTag.end` for self-closing tags, the end of the matching `</tag>` for paired leaf
 * tags (refusing nested/intervening `<` tags), or `null` if no valid matching closing tag exists.
 */
export function findLeafElementEnd(
  maskedLower: string,
  tagNameLower: string,
  openTag: XmlTagSpan,
  searchLimit: number,
): number | null {
  if (openTag.isSelfClosing) {
    return openTag.end;
  }
  const closing = findClosingTag(maskedLower, tagNameLower, openTag.end, searchLimit);
  if (closing === null) {
    return null;
  }
  const nextLt = maskedLower.indexOf("<", openTag.end);
  if (nextLt !== closing.start) {
    return null;
  }
  return closing.end;
}

/** Linear O(n) open/self-closing tag scanner on a comment-masked ASCII-lowercase buffer. */
export function findOpenTags(
  maskedLower: string,
  tagNameLower: string,
  rangeStart: number,
  rangeEnd: number,
): XmlTagSpan[] {
  const out: XmlTagSpan[] = [];
  let cursor = rangeStart;
  while (cursor < rangeEnd) {
    const lt = maskedLower.indexOf("<", cursor);
    if (lt < 0 || lt >= rangeEnd) {
      break;
    }
    const nameStart = skipWhitespace(maskedLower, lt + 1, rangeEnd);
    const nameEnd = nameStart + tagNameLower.length;
    if (
      nameEnd > rangeEnd ||
      !maskedLower.startsWith(tagNameLower, nameStart) ||
      (nameEnd < rangeEnd && !isXmlTagBoundary(maskedLower.charCodeAt(nameEnd)))
    ) {
      cursor = lt + 1;
      continue;
    }
    const closePos = findTagClose(maskedLower, nameEnd, rangeEnd);
    if (closePos < 0) {
      break;
    }
    const slashPos = findSelfClosingSlash(maskedLower, nameEnd, closePos);
    out.push({
      start: lt,
      end: closePos + 1,
      attrsStart: nameEnd,
      attrsEnd: slashPos >= 0 ? slashPos : closePos,
      isSelfClosing: slashPos >= 0,
    });
    cursor = closePos + 1;
  }
  return out;
}

/** Linear O(n) `<tag>...</tag>` or `<tag/>` block scanner on a comment-masked buffer. */
export function findTagBlocks(
  maskedLower: string,
  tagNameLower: string,
  rangeStart: number,
  rangeEnd: number,
): XmlBlockSpan[] {
  const out: XmlBlockSpan[] = [];
  let cursor = rangeStart;
  while (cursor < rangeEnd) {
    const lt = maskedLower.indexOf("<", cursor);
    if (lt < 0 || lt >= rangeEnd) {
      break;
    }
    const nameStart = skipWhitespace(maskedLower, lt + 1, rangeEnd);
    const nameEnd = nameStart + tagNameLower.length;
    if (
      nameEnd > rangeEnd ||
      !maskedLower.startsWith(tagNameLower, nameStart) ||
      (nameEnd < rangeEnd && !isXmlTagBoundary(maskedLower.charCodeAt(nameEnd)))
    ) {
      cursor = lt + 1;
      continue;
    }
    const closePos = findTagClose(maskedLower, nameEnd, rangeEnd);
    if (closePos < 0) {
      break;
    }
    const slashPos = findSelfClosingSlash(maskedLower, nameEnd, closePos);
    if (slashPos >= 0) {
      out.push({
        start: lt,
        end: closePos + 1,
        attrsStart: nameEnd,
        attrsEnd: slashPos,
        bodyStart: closePos + 1,
        bodyEnd: closePos + 1,
        isSelfClosing: true,
      });
      cursor = closePos + 1;
      continue;
    }
    const closing = findClosingTag(maskedLower, tagNameLower, closePos + 1, rangeEnd);
    if (closing === null) {
      break;
    }
    out.push({
      start: lt,
      end: closing.end,
      attrsStart: nameEnd,
      attrsEnd: closePos,
      bodyStart: closePos + 1,
      bodyEnd: closing.start,
      isSelfClosing: false,
    });
    cursor = closing.end;
  }
  return out;
}

function isXmlAttrNameChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 45 ||
    code === 58
  );
}

/** Append `nodesToAdd` to a `<Spec>`'s `nodes="..."` attribute in a single linear pass. */
export function updateNodesAttr(rawAttrs: string, nodesToAdd: readonly number[]): string {
  if (nodesToAdd.length === 0) {
    return rawAttrs;
  }
  const addCsv = nodesToAdd.join(",");
  const len = rawAttrs.length;
  let i = 0;
  while (i < len) {
    i = skipWhitespace(rawAttrs, i, len);
    const nameStart = i;
    while (i < len && isXmlAttrNameChar(rawAttrs.charCodeAt(i))) {
      i += 1;
    }
    const nameEnd = i;
    i = skipWhitespace(rawAttrs, i, len);
    if (i >= len || rawAttrs.charCodeAt(i) !== 61) {
      i = Math.max(i + 1, nameEnd + 1);
      continue;
    }
    i = skipWhitespace(rawAttrs, i + 1, len);
    if (i >= len) {
      break;
    }
    const quote = rawAttrs.charCodeAt(i);
    if (quote !== 34 && quote !== 39) {
      while (i < len && !isXmlWhitespace(rawAttrs.charCodeAt(i))) {
        i += 1;
      }
      continue;
    }
    const valStart = i + 1;
    const valEnd = rawAttrs.indexOf(quote === 34 ? '"' : "'", valStart);
    if (valEnd < 0) {
      break;
    }
    if (rawAttrs.slice(nameStart, nameEnd).toLowerCase() === "nodes") {
      const cur = rawAttrs.slice(valStart, valEnd).trim();
      const merged = cur.length > 0 ? `${cur},${addCsv}` : addCsv;
      return `${rawAttrs.slice(0, valStart)}${merged}${rawAttrs.slice(valEnd)}`;
    }
    i = valEnd + 1;
  }
  return `${rawAttrs} nodes="${addCsv}"`;
}

/** Build a clean removal edit for a standalone tag, trimming its indentation and single newline when on its own line. */
export function buildTagRemovalEdit(xml: string, start: number, end: number): XmlTextEdit {
  let lineStart = start;
  while (lineStart > 0) {
    const ch = xml.charCodeAt(lineStart - 1);
    if (ch !== 32 && ch !== 9) {
      break;
    }
    lineStart -= 1;
  }
  const atLineStart = lineStart === 0 || xml.charCodeAt(lineStart - 1) === 10;
  let lineEnd = end;
  while (lineEnd < xml.length) {
    const ch = xml.charCodeAt(lineEnd);
    if (ch !== 32 && ch !== 9) {
      break;
    }
    lineEnd += 1;
  }
  if (atLineStart) {
    if (xml.startsWith("\r\n", lineEnd)) {
      return { start: lineStart, end: lineEnd + 2, replacement: "" };
    }
    if (lineEnd < xml.length && xml.charCodeAt(lineEnd) === 10) {
      return { start: lineStart, end: lineEnd + 1, replacement: "" };
    }
    if (lineEnd === xml.length) {
      return { start: lineStart, end: lineEnd, replacement: "" };
    }
  }
  return { start, end, replacement: "" };
}

/** Apply non-overlapping text replacements from highest offset to lowest so earlier indices stay exact. */
export function applyDisjointXmlEdits(xml: string, edits: readonly XmlTextEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = xml;
  let prevStart = xml.length;
  for (const edit of sorted) {
    if (edit.end > prevStart || edit.start < 0 || edit.end < edit.start) {
      continue;
    }
    out = `${out.slice(0, edit.start)}${edit.replacement}${out.slice(edit.end)}`;
    prevStart = edit.start;
  }
  return out;
}
