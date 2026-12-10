// SPDX-License-Identifier: GPL-3.0-only

const ITEM_BLOCK_RE = /<Item\b([^>]*)>([\s\S]*?)<\/Item>/gi;
const SLOT_TAG_RE = /<Slot\b([^>]*)\/?>/gi;
const ATTR_ID_RE = /\bid\s*=\s*["'](\d+)["']/i;
const ATTR_NAME_RE = /\bname\s*=\s*["']([^"']+)["']/i;
const ATTR_ITEM_ID_RE = /\bitemId\s*=\s*["'](\d+)["']/i;

export interface XmlItemBaseRecord {
  readonly itemId: number;
  readonly rarity: string;
  readonly title: string;
  readonly baseName: string;
  readonly slots: readonly string[];
  readonly isWeaponSlot: boolean;
}

function stripXmlCommentsOnce(text: string): string {
  let out = "";
  let cursor = 0;
  let removed = false;
  while (cursor < text.length) {
    const open = text.indexOf("<!--", cursor);
    if (open < 0) {
      out += text.slice(cursor);
      break;
    }
    const close = text.indexOf("-->", open + 4);
    if (close < 0) {
      out += text.slice(cursor, open);
      removed = true;
      break;
    }
    out += text.slice(cursor, open);
    cursor = close + 3;
    removed = true;
  }
  return removed ? out : text;
}

function collapseDeepXmlCommentSplices(text: string): string {
  const out: number[] = [];
  let openPos = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    out.push(ch);
    const n = out.length;
    if (openPos === -1) {
      if (ch === 45 && n >= 4 && out[n - 4] === 60 && out[n - 3] === 33 && out[n - 2] === 45) {
        openPos = n - 4;
      }
    } else if (ch === 62 && n - openPos >= 7 && out[n - 3] === 45 && out[n - 2] === 45) {
      out.length = openPos;
      openPos = -1;
    }
  }
  let result = "";
  const chunkSize = 8192;
  for (let start = 0; start < out.length; start += chunkSize) {
    result += String.fromCharCode(...out.slice(start, start + chunkSize));
  }
  return result;
}

/** Iteratively strip XML comments (`<!-- ... -->`) in linear time, resisting nested splice attacks. */
export function stripXmlComments(xml: string): string {
  let cur = xml;
  for (let pass = 0; pass < 8; pass += 1) {
    if (!cur.includes("<!--")) {
      return cur;
    }
    const next = stripXmlCommentsOnce(cur);
    if (next === cur) {
      return cur;
    }
    cur = next;
  }
  return cur.includes("<!--") ? collapseDeepXmlCommentSplices(cur) : cur;
}

function matchesAsciiLowerAt(text: string, offset: number, lowerWord: string): boolean {
  if (offset + lowerWord.length > text.length) {
    return false;
  }
  for (let k = 0; k < lowerWord.length; k += 1) {
    const code = text.charCodeAt(offset + k);
    const lowered = code >= 65 && code <= 90 ? code + 32 : code;
    if (lowered !== lowerWord.charCodeAt(k)) {
      return false;
    }
  }
  return true;
}

/**
 * Extract the inner text of the first non-commented `<Notes>...</Notes>` tag in linear time,
 * preserving UTF-16 indices (safe against Turkish dotted-I expansion and ReDoS).
 */
export function extractNotesTagInner(xml: string): string {
  const clean = stripXmlComments(xml);
  const target = "notes";
  const len = clean.length;
  let pos = 0;
  let openEnd = -1;
  while (pos < len) {
    const lt = clean.indexOf("<", pos);
    if (lt < 0) {
      return "";
    }
    let i = lt + 1;
    while (i < len && /\s/.test(clean.charAt(i))) {
      i += 1;
    }
    if (matchesAsciiLowerAt(clean, i, target)) {
      let j = i + target.length;
      if (j < len && (clean.charCodeAt(j) === 62 || /\s/.test(clean.charAt(j)))) {
        while (j < len && clean.charCodeAt(j) !== 62) {
          j += 1;
        }
        if (j < len && clean.charCodeAt(j) === 62) {
          let prev = j - 1;
          while (prev > i + target.length && /\s/.test(clean.charAt(prev))) {
            prev -= 1;
          }
          if (clean.charCodeAt(prev) !== 47) {
            openEnd = j + 1;
            break;
          }
        }
      }
    }
    pos = lt + 1;
  }
  if (openEnd < 0) {
    return "";
  }
  pos = openEnd;
  while (pos < len) {
    const lt = clean.indexOf("<", pos);
    if (lt < 0) {
      return "";
    }
    let i = lt + 1;
    while (i < len && /\s/.test(clean.charAt(i))) {
      i += 1;
    }
    if (i < len && clean.charCodeAt(i) === 47) {
      i += 1;
      while (i < len && /\s/.test(clean.charAt(i))) {
        i += 1;
      }
      if (matchesAsciiLowerAt(clean, i, target)) {
        let j = i + target.length;
        while (j < len && /\s/.test(clean.charAt(j))) {
          j += 1;
        }
        if (j < len && clean.charCodeAt(j) === 62) {
          return clean.slice(openEnd, lt);
        }
      }
    }
    pos = lt + 1;
  }
  return "";
}

/** Decode standard XML named/numeric entities (decoding `&amp;` last to avoid double-unescaping). */
export function decodeBasicXmlEntities(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");
}

export function extractNotesTextFromXml(xml: string): string {
  const inner = extractNotesTagInner(xml);
  return inner.length > 0 ? decodeBasicXmlEntities(inner) : "";
}

/** Extract `slotName -> raw item text` from non-commented `<Item>` and `<Slot>` blocks. */
export function extractRawItemsBySlotFromXml(xml: string): Map<string, string> {
  const clean = stripXmlComments(xml);
  const byId = new Map<number, string>();
  ITEM_BLOCK_RE.lastIndex = 0;
  let itemMatch = ITEM_BLOCK_RE.exec(clean);
  while (itemMatch !== null) {
    const attrs = itemMatch[1] ?? "";
    const body = decodeBasicXmlEntities((itemMatch[2] ?? "").trim());
    const idRaw = ATTR_ID_RE.exec(attrs)?.[1];
    if (idRaw !== undefined && body.length > 0) {
      const id = Number.parseInt(idRaw, 10);
      if (Number.isSafeInteger(id) && id > 0) {
        byId.set(id, body);
      }
    }
    itemMatch = ITEM_BLOCK_RE.exec(clean);
  }

  const bySlot = new Map<string, string>();
  SLOT_TAG_RE.lastIndex = 0;
  let slotMatch = SLOT_TAG_RE.exec(clean);
  while (slotMatch !== null) {
    const attrs = slotMatch[1] ?? "";
    const slotName = ATTR_NAME_RE.exec(attrs)?.[1];
    const itemIdRaw = ATTR_ITEM_ID_RE.exec(attrs)?.[1];
    if (slotName !== undefined && itemIdRaw !== undefined) {
      const id = Number.parseInt(itemIdRaw, 10);
      const raw = byId.get(id);
      if (raw !== undefined && !bySlot.has(slotName)) {
        bySlot.set(slotName, raw);
      }
    }
    slotMatch = SLOT_TAG_RE.exec(clean);
  }
  return bySlot;
}

export function extractXmlItemBases(xmlText: string): readonly XmlItemBaseRecord[] {
  const clean = stripXmlComments(xmlText);
  const slotRefs = new Map<number, string[]>();
  SLOT_TAG_RE.lastIndex = 0;
  let slotMatch = SLOT_TAG_RE.exec(clean);
  while (slotMatch !== null) {
    const attrs = slotMatch[1] ?? "";
    const nameMatch = ATTR_NAME_RE.exec(attrs);
    const idMatch = ATTR_ITEM_ID_RE.exec(attrs);
    if (nameMatch?.[1] && idMatch?.[1]) {
      const iid = Number.parseInt(idMatch[1], 10);
      if (iid > 0) {
        const list = slotRefs.get(iid) ?? [];
        if (!list.includes(nameMatch[1])) {
          list.push(nameMatch[1]);
        }
        slotRefs.set(iid, list);
      }
    }
    slotMatch = SLOT_TAG_RE.exec(clean);
  }

  const parsed: XmlItemBaseRecord[] = [];
  ITEM_BLOCK_RE.lastIndex = 0;
  let itemMatch = ITEM_BLOCK_RE.exec(clean);
  while (itemMatch !== null) {
    const attrs = itemMatch[1] ?? "";
    const body = itemMatch[2] ?? "";
    const idMatch = ATTR_ID_RE.exec(attrs);
    if (idMatch?.[1]) {
      const iid = Number.parseInt(idMatch[1], 10);
      const rawLines = body
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      let rarity = "Normal";
      const headerLines: string[] = [];
      for (const ln of rawLines) {
        if (ln.startsWith("Rarity:")) {
          rarity = ln.slice("Rarity:".length).trim();
          continue;
        }
        if (ln.startsWith("--------")) {
          break;
        }
        if (
          ln.startsWith("Item Class:") ||
          ln.startsWith("Unique ID:") ||
          ln.startsWith("Item Level:") ||
          ln.startsWith("Quality:") ||
          ln.startsWith("Sockets:")
        ) {
          continue;
        }
        headerLines.push(ln);
        if (headerLines.length >= 2) {
          break;
        }
      }
      const upperRarity = rarity.toUpperCase();
      let title = "";
      let baseName = "";
      if ((upperRarity === "RARE" || upperRarity === "UNIQUE") && headerLines.length >= 2) {
        title = headerLines[0] ?? "";
        baseName = headerLines[1] ?? "";
      } else if (headerLines.length > 0) {
        baseName = headerLines[0] ?? "";
      }
      const slots = slotRefs.get(iid) ?? [];
      parsed.push({
        itemId: iid,
        rarity,
        title,
        baseName,
        slots,
        isWeaponSlot: slots.some((s) => s.startsWith("Weapon")),
      });
    }
    itemMatch = ITEM_BLOCK_RE.exec(clean);
  }
  return parsed;
}
