// SPDX-License-Identifier: GPL-3.0-only
import { ownValue, trimTrailingChars } from "@pob4agents/core";
import { sanitizeSafeMarkdownHttpUrl } from "./url.js";

export interface D2CoreEntityRef {
  readonly label: string;
  readonly kind?: string | undefined;
  readonly ref?: string | undefined;
}

export interface D2CoreRichTextLink {
  readonly text: string;
  readonly url: string;
}

export interface D2CoreRichTextResult {
  readonly markdown: string;
  readonly entities: readonly D2CoreEntityRef[];
  readonly links: readonly D2CoreRichTextLink[];
  readonly images: readonly string[];
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  middot: "·",
  copy: "©",
};

const INLINE_DATA_IMAGE_RE = /^data:image\//i;
const MAX_ENTITY_BODY_LEN = 16;

function decodeSingleEntity(body: string, full: string): string {
  if (body.length === 0 || body.length > MAX_ENTITY_BODY_LEN) {
    return full;
  }
  if (body.charCodeAt(0) === 35) {
    // Numeric character reference: &#123; or &#x1F;
    const isHex = body.length > 1 && (body.charCodeAt(1) === 120 || body.charCodeAt(1) === 88);
    const digits = isHex ? body.slice(2) : body.slice(1);
    if (digits.length === 0) {
      return full;
    }
    for (let i = 0; i < digits.length; i += 1) {
      const c = digits.charCodeAt(i);
      const isDec = c >= 48 && c <= 57;
      const isHexChar = isDec || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
      if (isHex ? !isHexChar : !isDec) {
        return full;
      }
    }
    const cp = Number.parseInt(digits, isHex ? 16 : 10);
    if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      return full;
    }
    return String.fromCodePoint(cp);
  }
  const hit = ownValue(NAMED_HTML_ENTITIES, body.toLowerCase());
  return hit !== undefined ? hit : full;
}

/**
 * Linear O(n) HTML entity decoder safe against out-of-range numeric entities and surrogates.
 */
export function decodeHtmlEntitiesLinear(text: string): string {
  if (!text.includes("&")) {
    return text;
  }
  let out = "";
  let cursor = 0;
  while (cursor < text.length) {
    const amp = text.indexOf("&", cursor);
    if (amp === -1) {
      out += text.slice(cursor);
      break;
    }
    const maxScan = Math.min(text.length, amp + MAX_ENTITY_BODY_LEN + 2);
    let semi = -1;
    for (let j = amp + 1; j < maxScan; j += 1) {
      const ch = text.charCodeAt(j);
      if (ch === 59) {
        semi = j;
        break;
      }
      if (ch === 38) {
        break;
      }
    }
    if (semi === -1) {
      out += text.slice(cursor, amp + 1);
      cursor = amp + 1;
      continue;
    }
    const body = text.slice(amp + 1, semi);
    const decoded = decodeSingleEntity(body, text.slice(amp, semi + 1));
    out += text.slice(cursor, amp) + decoded;
    cursor = semi + 1;
  }
  return out;
}

function isAsciiSpace(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12;
}

function isTagNameChar(ch: number): boolean {
  return (
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    (ch >= 48 && ch <= 57) ||
    ch === 45 ||
    ch === 95
  );
}

/**
 * Find the closing `>` of an HTML tag starting at `ltPos` in linear time, respecting quoted attributes.
 */
function findTagClose(html: string, ltPos: number): number {
  let quote = 0;
  for (let i = ltPos + 1; i < html.length; i += 1) {
    const ch = html.charCodeAt(i);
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

interface ParsedHtmlTag {
  readonly name: string;
  readonly isClosing: boolean;
  readonly isSelfClosing: boolean;
  readonly attrs: Map<string, string>;
}

function parseTagHead(rawInside: string): ParsedHtmlTag | null {
  let i = 0;
  const len = rawInside.length;
  while (i < len && isAsciiSpace(rawInside.charCodeAt(i))) {
    i += 1;
  }
  if (i >= len) {
    return null;
  }
  let isClosing = false;
  if (rawInside.charCodeAt(i) === 47) {
    isClosing = true;
    i += 1;
    while (i < len && isAsciiSpace(rawInside.charCodeAt(i))) {
      i += 1;
    }
  }
  const nameStart = i;
  while (i < len && isTagNameChar(rawInside.charCodeAt(i))) {
    i += 1;
  }
  if (i === nameStart) {
    return null;
  }
  const name = rawInside.slice(nameStart, i).toLowerCase();
  const attrs = new Map<string, string>();
  let isSelfClosing = false;

  while (i < len) {
    while (i < len && isAsciiSpace(rawInside.charCodeAt(i))) {
      i += 1;
    }
    if (i >= len) {
      break;
    }
    if (rawInside.charCodeAt(i) === 47) {
      isSelfClosing = true;
      i += 1;
      continue;
    }
    const keyStart = i;
    while (i < len) {
      const ch = rawInside.charCodeAt(i);
      if (isAsciiSpace(ch) || ch === 61 || ch === 47) {
        break;
      }
      i += 1;
    }
    const key = rawInside.slice(keyStart, i).toLowerCase();
    while (i < len && isAsciiSpace(rawInside.charCodeAt(i))) {
      i += 1;
    }
    let val = "";
    if (i < len && rawInside.charCodeAt(i) === 61) {
      i += 1;
      while (i < len && isAsciiSpace(rawInside.charCodeAt(i))) {
        i += 1;
      }
      if (i < len && (rawInside.charCodeAt(i) === 34 || rawInside.charCodeAt(i) === 39)) {
        const q = rawInside.charCodeAt(i);
        i += 1;
        const valStart = i;
        while (i < len && rawInside.charCodeAt(i) !== q) {
          i += 1;
        }
        val = decodeHtmlEntitiesLinear(rawInside.slice(valStart, i));
        if (i < len) {
          i += 1;
        }
      } else {
        const valStart = i;
        while (i < len && !isAsciiSpace(rawInside.charCodeAt(i))) {
          i += 1;
        }
        val = decodeHtmlEntitiesLinear(rawInside.slice(valStart, i));
      }
    }
    if (key.length > 0) {
      attrs.set(key, val);
    }
  }

  return { name, isClosing, isSelfClosing, attrs };
}

function parseMentionTooltip(tooltip: string | undefined): {
  readonly kind?: string | undefined;
  readonly ref?: string | undefined;
} {
  if (tooltip === undefined || tooltip.length === 0) {
    return {};
  }
  const trimmed = tooltip.trim();
  const body = trimmed.startsWith("poe2_db:") ? trimmed.slice("poe2_db:".length) : trimmed;
  const pipeIdx = body.indexOf("|");
  if (pipeIdx < 0) {
    return body.length > 0 ? { ref: body } : {};
  }
  const kind = body.slice(0, pipeIdx).trim();
  const rawRef = body.slice(pipeIdx + 1).trim();
  let decodedRef = rawRef;
  try {
    decodedRef = decodeURIComponent(rawRef);
  } catch {
    decodedRef = rawRef;
  }
  return {
    ...(kind.length > 0 ? { kind } : {}),
    ...(decodedRef.length > 0 ? { ref: decodedRef } : {}),
  };
}

function formatInlineCodeVerbatim(codeText: string): string {
  if (codeText.length === 0) {
    return "";
  }
  // Pick a backtick delimiter longer than any contiguous backtick run inside the text
  // so vendor filter regexes and quotes remain 100% verbatim.
  let maxRun = 0;
  let curRun = 0;
  for (let i = 0; i < codeText.length; i += 1) {
    if (codeText.charCodeAt(i) === 96) {
      curRun += 1;
      if (curRun > maxRun) {
        maxRun = curRun;
      }
    } else {
      curRun = 0;
    }
  }
  const fence = "`".repeat(maxRun + 1);
  const needsPad = codeText.charCodeAt(0) === 96 || codeText.charCodeAt(codeText.length - 1) === 96;
  return needsPad ? `${fence} ${codeText} ${fence}` : `${fence}${codeText}${fence}`;
}

function formatMentionLabel(rawLabel: string): string {
  const trimmed = rawLabel.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.length >= 2) {
    return trimmed;
  }
  return `[${trimmed}]`;
}

function normalizeMarkdownWhitespace(raw: string): string {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let consecutiveBlank = 0;
  for (const line of lines) {
    const cleaned = trimTrailingChars(line, " \t");
    if (cleaned.trim().length === 0) {
      if (out.length > 0 && consecutiveBlank < 1) {
        out.push("");
        consecutiveBlank += 1;
      }
    } else {
      out.push(cleaned);
      consecutiveBlank = 0;
    }
  }
  while (out.length > 0 && out[out.length - 1] === "") {
    out.pop();
  }
  return out.join("\n");
}

interface LinkCapture {
  readonly href: string;
  readonly parts: string[];
}

interface MentionCapture {
  readonly dataValue: string;
  readonly tooltip: string | undefined;
  readonly parts: string[];
  depth: number;
}

interface RichTextState {
  readonly out: string[];
  readonly entities: D2CoreEntityRef[];
  readonly seenEntities: Set<string>;
  readonly links: D2CoreRichTextLink[];
  readonly seenLinks: Set<string>;
  readonly images: string[];
  readonly seenImages: Set<string>;
  inPre: boolean;
  codeDepth: number;
  codeParts: string[];
  activeLink: LinkCapture | null;
  activeMention: MentionCapture | null;
  blockquoteDepth: number;
  listItemOpen: boolean;
}

function emitRichText(st: RichTextState, chunk: string): void {
  if (chunk.length === 0) return;
  if (st.codeDepth > 0) {
    st.codeParts.push(chunk);
  } else if (st.activeMention !== null) {
    st.activeMention.parts.push(chunk);
  } else if (st.activeLink !== null) {
    st.activeLink.parts.push(chunk);
  } else {
    st.out.push(chunk);
  }
}

function emitRichNewline(st: RichTextState, double = false): void {
  if (st.codeDepth > 0) {
    st.codeParts.push("\n");
    return;
  }
  if (st.activeLink !== null) {
    const last = st.activeLink.parts[st.activeLink.parts.length - 1];
    if (st.activeLink.parts.length > 0 && last !== undefined && !last.endsWith(" ")) {
      st.activeLink.parts.push(" ");
    }
    return;
  }
  if (st.activeMention !== null) {
    const last = st.activeMention.parts[st.activeMention.parts.length - 1];
    if (st.activeMention.parts.length > 0 && last !== undefined && !last.endsWith(" ")) {
      st.activeMention.parts.push(" ");
    }
    return;
  }
  const prefix = st.blockquoteDepth > 0 ? "> " : "";
  st.out.push(double ? `\n\n${prefix}` : `\n${prefix}`);
}

function recordMentionEntity(st: RichTextState, label: string, tooltip: string | undefined): void {
  const cleanLabel = label.replace(/^\[|\]$/g, "").trim();
  if (cleanLabel.length === 0) return;
  const parsedTip = parseMentionTooltip(tooltip);
  const dedupeKey = `${cleanLabel}|${parsedTip.kind ?? ""}|${parsedTip.ref ?? ""}`;
  if (!st.seenEntities.has(dedupeKey)) {
    st.seenEntities.add(dedupeKey);
    st.entities.push({
      label: cleanLabel,
      ...(parsedTip.kind !== undefined ? { kind: parsedTip.kind } : {}),
      ...(parsedTip.ref !== undefined ? { ref: parsedTip.ref } : {}),
    });
  }
}

function handleRichTextTag(st: RichTextState, tag: ParsedHtmlTag): void {
  const { name } = tag;
  if (name === "pre") {
    st.inPre = !tag.isClosing;
    return;
  }
  if (name === "code") {
    if (!tag.isClosing && !tag.isSelfClosing) {
      if (st.codeDepth === 0) st.codeParts = [];
      st.codeDepth += 1;
    } else if (tag.isClosing && st.codeDepth > 0) {
      st.codeDepth -= 1;
      if (st.codeDepth === 0) {
        const rawCode = st.codeParts.join("");
        st.codeParts = [];
        const formatted =
          st.inPre || rawCode.includes("\n")
            ? `\n\`\`\`\n${rawCode}\n\`\`\`\n`
            : formatInlineCodeVerbatim(rawCode);
        emitRichText(st, formatted);
      }
    }
    return;
  }
  if (st.codeDepth > 0) {
    if (name === "br") st.codeParts.push("\n");
    return;
  }
  if (name === "span") {
    if (!tag.isClosing) {
      if (st.activeMention !== null) {
        if (!tag.isSelfClosing) st.activeMention.depth += 1;
      } else if (tag.attrs.get("data-w-e-type") === "mention") {
        const dataValue = (tag.attrs.get("data-value") ?? "").trim();
        const tooltip = tag.attrs.get("tooltip");
        if (tag.isSelfClosing) {
          recordMentionEntity(st, dataValue, tooltip);
          emitRichText(st, formatMentionLabel(dataValue));
        } else {
          st.activeMention = { dataValue, tooltip, parts: [], depth: 1 };
        }
      }
    } else if (st.activeMention !== null) {
      st.activeMention.depth -= 1;
      if (st.activeMention.depth === 0) {
        const finished = st.activeMention;
        st.activeMention = null;
        const label = finished.dataValue || finished.parts.join("").trim();
        recordMentionEntity(st, label, finished.tooltip);
        emitRichText(st, formatMentionLabel(label));
      }
    }
    return;
  }
  if (name === "a") {
    if (!tag.isClosing && !tag.isSelfClosing) {
      st.activeLink = { href: (tag.attrs.get("href") ?? "").trim(), parts: [] };
    } else if (tag.isClosing && st.activeLink !== null) {
      const finished = st.activeLink;
      st.activeLink = null;
      const linkText = finished.parts
        .join("")
        .replace(/[\r\n]+/g, " ")
        .trim();
      const safeHref = sanitizeSafeMarkdownHttpUrl(finished.href);
      if (safeHref !== null) {
        const displayText = linkText.length > 0 ? linkText : safeHref;
        if (!st.seenLinks.has(safeHref)) {
          st.seenLinks.add(safeHref);
          st.links.push({ text: displayText, url: safeHref });
        }
        emitRichText(st, displayText === safeHref ? safeHref : `[${displayText}](${safeHref})`);
      } else if (linkText.length > 0) {
        emitRichText(st, linkText);
      }
    }
    return;
  }
  if (name === "img" && !tag.isClosing) {
    const src = (tag.attrs.get("src") ?? "").trim();
    const alt = (tag.attrs.get("alt") ?? "").replace(/[\r\n]+/g, " ").trim();
    const safeSrc = sanitizeSafeMarkdownHttpUrl(src);
    if (safeSrc !== null) {
      if (!st.seenImages.has(safeSrc)) {
        st.seenImages.add(safeSrc);
        st.images.push(safeSrc);
      }
      emitRichText(st, `![${alt}](${safeSrc})`);
    } else if (INLINE_DATA_IMAGE_RE.test(src)) {
      emitRichText(
        st,
        alt.length > 0 ? `![${alt}]([inline-image omitted])` : "![image]([inline-image omitted])",
      );
    }
    return;
  }
  if (name === "br") {
    emitRichNewline(st, false);
  } else if (name === "hr") {
    st.out.push("\n\n---\n\n");
  } else if (name === "blockquote") {
    if (!tag.isClosing) {
      st.blockquoteDepth += 1;
      st.out.push("\n> ");
    } else if (st.blockquoteDepth > 0) {
      st.blockquoteDepth -= 1;
      st.out.push("\n\n");
    }
  } else if (
    name === "h1" ||
    name === "h2" ||
    name === "h3" ||
    name === "h4" ||
    name === "h5" ||
    name === "h6"
  ) {
    if (!tag.isClosing) {
      const level = Number.parseInt(name.slice(1), 10);
      st.out.push(`\n\n${"#".repeat(Math.min(6, Math.max(1, level)))} `);
    } else {
      st.out.push("\n\n");
    }
  } else if (name === "li") {
    st.listItemOpen = !tag.isClosing;
    st.out.push(tag.isClosing ? "\n" : "\n- ");
  } else if (name === "p" || name === "div" || name === "tr") {
    if (!tag.isClosing) {
      if (!st.listItemOpen) emitRichNewline(st, name === "p");
    } else {
      emitRichNewline(st, false);
    }
  } else if (name === "td" || name === "th") {
    if (tag.isClosing) emitRichText(st, " | ");
  } else if (name === "ul" || name === "ol") {
    st.out.push("\n");
  }
}

/**
 * Convert d2core HTML rich text into clean Markdown in strict O(n) linear time.
 * Preserves mention entities as `[label]`, `<code>` vendor regexes verbatim, safe `https?://`
 * links as `[text](url)`, and `https?://` images as `![alt](url)` (omitting massive base64 blobs).
 */
export function convertD2CoreRichTextToMarkdown(html: string): D2CoreRichTextResult {
  if (html.trim().length === 0) {
    return { markdown: "", entities: [], links: [], images: [] };
  }
  const st: RichTextState = {
    out: [],
    entities: [],
    seenEntities: new Set<string>(),
    links: [],
    seenLinks: new Set<string>(),
    images: [],
    seenImages: new Set<string>(),
    inPre: false,
    codeDepth: 0,
    codeParts: [],
    activeLink: null,
    activeMention: null,
    blockquoteDepth: 0,
    listItemOpen: false,
  };

  let cursor = 0;
  let lowerHtml: string | null = null;
  while (cursor < html.length) {
    const lt = html.indexOf("<", cursor);
    if (lt === -1) {
      emitRichText(st, decodeHtmlEntitiesLinear(html.slice(cursor)));
      break;
    }
    if (lt > cursor) {
      emitRichText(st, decodeHtmlEntitiesLinear(html.slice(cursor, lt)));
    }
    if (html.startsWith("<!--", lt)) {
      const commentEnd = html.indexOf("-->", lt + 4);
      cursor = commentEnd === -1 ? html.length : commentEnd + 3;
      continue;
    }
    const gt = findTagClose(html, lt);
    if (gt === -1) {
      emitRichText(st, decodeHtmlEntitiesLinear(html.slice(lt)));
      break;
    }
    const tag = parseTagHead(html.slice(lt + 1, gt));
    cursor = gt + 1;
    if (tag === null) continue;
    if ((tag.name === "script" || tag.name === "style") && !tag.isClosing && !tag.isSelfClosing) {
      if (lowerHtml === null) {
        lowerHtml = html.toLowerCase();
      }
      const closeMarker = `</${tag.name}`;
      let searchFrom = cursor;
      let closedAt = -1;
      while (searchFrom < lowerHtml.length) {
        const hit = lowerHtml.indexOf(closeMarker, searchFrom);
        if (hit === -1) {
          break;
        }
        const boundaryPos = hit + closeMarker.length;
        const boundaryCh = boundaryPos < lowerHtml.length ? lowerHtml.charCodeAt(boundaryPos) : 62;
        if (boundaryCh === 62 || boundaryCh === 47 || isAsciiSpace(boundaryCh)) {
          const closeGt = html.indexOf(">", boundaryPos);
          closedAt = closeGt >= 0 ? closeGt + 1 : html.length;
          break;
        }
        searchFrom = boundaryPos;
      }
      if (closedAt === -1) {
        cursor = html.length;
        break;
      }
      cursor = closedAt;
      continue;
    }
    handleRichTextTag(st, tag);
  }

  if (st.codeDepth > 0 && st.codeParts.length > 0) {
    st.out.push(formatInlineCodeVerbatim(st.codeParts.join("")));
  }
  if (st.activeMention !== null) {
    const label = st.activeMention.dataValue || st.activeMention.parts.join("").trim();
    recordMentionEntity(st, label, st.activeMention.tooltip);
    st.out.push(formatMentionLabel(label));
  }
  if (st.activeLink !== null) {
    const text = st.activeLink.parts.join("").trim();
    if (text.length > 0) st.out.push(text);
  }

  return {
    markdown: normalizeMarkdownWhitespace(st.out.join("")),
    entities: st.entities,
    links: st.links,
    images: st.images,
  };
}
