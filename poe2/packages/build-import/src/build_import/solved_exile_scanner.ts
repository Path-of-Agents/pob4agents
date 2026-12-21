// SPDX-License-Identifier: GPL-3.0-only
import { isRecord } from "@pob4agents/core";

const SHARED_BUILD_MARKER = "window.__SE_SHARED_BUILD__";

function isAsciiWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isJsIdentifierChar(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || isAsciiLetter(code) || code === 0x5f || code === 0x24;
}

function matchesAsciiKeywordAt(text: string, pos: number, lowerKeyword: string): boolean {
  if (pos + lowerKeyword.length > text.length) {
    return false;
  }
  for (let i = 0; i < lowerKeyword.length; i += 1) {
    const ch = text.charCodeAt(pos + i);
    const lower = ch >= 0x41 && ch <= 0x5a ? ch + 32 : ch;
    if (lower !== lowerKeyword.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function isScriptOpenTagAt(html: string, ltIdx: number): boolean {
  if (!matchesAsciiKeywordAt(html, ltIdx, "<script")) {
    return false;
  }
  const nextPos = ltIdx + 7;
  if (nextPos >= html.length) {
    return false;
  }
  const next = html.charCodeAt(nextPos);
  return isAsciiWhitespace(next) || next === 0x3e || next === 0x2f;
}

function isScriptCloseTagAt(html: string, ltIdx: number): boolean {
  if (!matchesAsciiKeywordAt(html, ltIdx, "</script")) {
    return false;
  }
  const nextPos = ltIdx + 8;
  if (nextPos >= html.length) {
    return true;
  }
  const next = html.charCodeAt(nextPos);
  return isAsciiWhitespace(next) || next === 0x3e;
}

function skipHtmlOpenTag(
  html: string,
  ltIdx: number,
): { readonly endIndex: number; readonly selfClosing: boolean } {
  let quote = 0;
  let lastNonWs = 0;
  for (let i = ltIdx + 1; i < html.length; i += 1) {
    const ch = html.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) {
        quote = 0;
      }
      continue;
    }
    if (ch === 0x22 || ch === 0x27) {
      quote = ch;
      lastNonWs = ch;
      continue;
    }
    if (ch === 0x3e) {
      return { endIndex: i + 1, selfClosing: lastNonWs === 0x2f };
    }
    if (!isAsciiWhitespace(ch)) {
      lastNonWs = ch;
    }
  }
  return { endIndex: html.length, selfClosing: false };
}

function skipJsStringLiteral(text: string, openQuoteIdx: number): number {
  const quote = text.charCodeAt(openQuoteIdx);
  let escaped = false;
  for (let i = openQuoteIdx + 1; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === 0x5c) {
      escaped = true;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
  }
  return text.length;
}

function scanBalancedJsonObjectInScript(
  text: string,
  openBraceIdx: number,
): { readonly json: string | null; readonly endIndex: number } {
  if (text.charCodeAt(openBraceIdx) !== 0x7b) {
    return { json: null, endIndex: openBraceIdx };
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openBraceIdx; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === 0x5c) {
        escaped = true;
      } else if (ch === 0x22) {
        inString = false;
      }
      continue;
    }
    if (ch === 0x3c && isScriptCloseTagAt(text, i)) {
      return { json: null, endIndex: i };
    }
    if (ch === 0x22) {
      inString = true;
    } else if (ch === 0x7b) {
      depth += 1;
    } else if (ch === 0x7d) {
      depth -= 1;
      if (depth === 0) {
        return { json: text.slice(openBraceIdx, i + 1), endIndex: i + 1 };
      }
    }
  }
  return { json: null, endIndex: text.length };
}

function scanAssignmentAfterMarker(
  html: string,
  markerEndIdx: number,
  candidates: string[],
): number {
  let cursor = markerEndIdx;
  while (cursor < html.length && isAsciiWhitespace(html.charCodeAt(cursor))) {
    cursor += 1;
  }
  if (cursor < html.length && html.charCodeAt(cursor) === 0x3d) {
    cursor += 1;
    while (cursor < html.length && isAsciiWhitespace(html.charCodeAt(cursor))) {
      cursor += 1;
    }
    if (cursor < html.length && html.charCodeAt(cursor) === 0x7b) {
      const scanned = scanBalancedJsonObjectInScript(html, cursor);
      if (scanned.json !== null) {
        candidates.push(scanned.json);
      }
      return scanned.endIndex > cursor ? scanned.endIndex : cursor + 1;
    }
  }
  return cursor;
}

function scanScriptBodyForCandidates(
  html: string,
  bodyStart: number,
  candidates: string[],
): number {
  let i = bodyStart;
  while (i < html.length) {
    const ch = html.charCodeAt(i);
    if (ch === 0x3c && isScriptCloseTagAt(html, i)) {
      const closeGt = html.indexOf(">", i + 8);
      return closeGt === -1 ? html.length : closeGt + 1;
    }
    if (ch === 0x22 || ch === 0x27 || ch === 0x60) {
      i = skipJsStringLiteral(html, i);
      continue;
    }
    if (ch === 0x2f && i + 1 < html.length) {
      const next = html.charCodeAt(i + 1);
      if (next === 0x2f) {
        i += 2;
        while (i < html.length) {
          const c = html.charCodeAt(i);
          if (c === 0x0a || c === 0x0d) {
            i += 1;
            break;
          }
          if (c === 0x3c && isScriptCloseTagAt(html, i)) {
            break;
          }
          i += 1;
        }
        continue;
      }
      if (next === 0x2a) {
        const endComment = html.indexOf("*/", i + 2);
        i = endComment === -1 ? html.length : endComment + 2;
        continue;
      }
    }
    if (
      ch === 0x77 &&
      html.startsWith(SHARED_BUILD_MARKER, i) &&
      (i === bodyStart || !isJsIdentifierChar(html.charCodeAt(i - 1)))
    ) {
      i = scanAssignmentAfterMarker(html, i + SHARED_BUILD_MARKER.length, candidates);
      continue;
    }
    i += 1;
  }
  return html.length;
}

function scanScriptBodyFallbackForCandidates(
  html: string,
  bodyStart: number,
  candidates: string[],
): number {
  let pos = bodyStart;
  while (pos < html.length) {
    const markerIdx = html.indexOf(SHARED_BUILD_MARKER, pos);
    let closeIdx = -1;
    let searchLt = pos;
    const scanLimit = markerIdx === -1 ? html.length : markerIdx;
    while (searchLt < scanLimit) {
      const lt = html.indexOf("<", searchLt);
      if (lt === -1 || lt >= scanLimit) {
        break;
      }
      if (isScriptCloseTagAt(html, lt)) {
        closeIdx = lt;
        break;
      }
      searchLt = lt + 1;
    }
    if (closeIdx !== -1) {
      const closeGt = html.indexOf(">", closeIdx + 8);
      return closeGt === -1 ? html.length : closeGt + 1;
    }
    if (markerIdx === -1) {
      return html.length;
    }
    if (markerIdx > bodyStart && isJsIdentifierChar(html.charCodeAt(markerIdx - 1))) {
      pos = markerIdx + SHARED_BUILD_MARKER.length;
      continue;
    }
    pos = scanAssignmentAfterMarker(html, markerIdx + SHARED_BUILD_MARKER.length, candidates);
  }
  return html.length;
}

function scanSolvedExileScriptCandidates(html: string, fallback = false): readonly string[] {
  const candidates: string[] = [];
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) {
      break;
    }
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      if (endComment === -1) {
        break;
      }
      pos = endComment + 3;
      continue;
    }
    if (isScriptOpenTagAt(html, lt)) {
      const tag = skipHtmlOpenTag(html, lt);
      pos = tag.selfClosing
        ? tag.endIndex
        : fallback
          ? scanScriptBodyFallbackForCandidates(html, tag.endIndex, candidates)
          : scanScriptBodyForCandidates(html, tag.endIndex, candidates);
      continue;
    }
    if (lt + 1 < html.length && isAsciiLetter(html.charCodeAt(lt + 1))) {
      pos = skipHtmlOpenTag(html, lt).endIndex;
      continue;
    }
    pos = lt + 1;
  }
  return candidates;
}

export function collectSolvedExileScriptCandidates(html: string): readonly string[] {
  const primary = scanSolvedExileScriptCandidates(html, false);
  if (primary.length > 0) {
    return primary;
  }
  // Fallback when an unparsed JS regex literal with a bare quote (e.g. `/"/`) hides the marker in primary pass.
  return scanSolvedExileScriptCandidates(html, true);
}

/**
 * Linear-time `<script>`-scoped, string-aware, balanced-brace extractor for
 * `window.__SE_SHARED_BUILD__ = {...}`. Skips HTML comments, `<meta>`/attribute text, and
 * non-object/invalid candidates while safely ignoring trailing JS statements (e.g. `;var c=...`)
 * and escaped quotes/braces/`</script>` inside JSON strings.
 */
export function extractSolvedExileSharedBuildJson(html: string): string | null {
  const candidates = collectSolvedExileScriptCandidates(html);
  for (const rawJson of candidates) {
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (isRecord(parsed)) {
        return rawJson;
      }
    } catch {
      // Keep scanning remaining <script> candidates in linear time.
    }
  }
  return null;
}
