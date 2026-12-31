// SPDX-License-Identifier: GPL-3.0-only
import { extractLuaTableBody } from "@pob4agents/game-data";
import { parseJewelSlotsFromLua } from "@pob4agents/lua-bridge";

const RE_CONN_ID = /(?:\[\s*"id"\s*\]|\bid\b)\s*=\s*(\d+)/g;

/** Find the closing `}` matching the `{` at `braceStart` respecting Lua strings. */
function findMatchingBrace(text: string, braceStart: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = braceStart; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (inStr) {
      if (ch === 92) {
        i += 1;
        continue;
      }
      if (ch === 34) inStr = false;
    } else if (ch === 34) {
      inStr = true;
    } else if (ch === 123) {
      depth += 1;
    } else if (ch === 125) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Fast O(1)-slice locator for `[id]={...}` inside `nodes={...}` (handles minified & formatted Lua). */
export function extractSingleNodeBlockFast(nodesRegion: string, id: number): string | null {
  const prefix = `[${id}]`;
  let searchFrom = 0;
  while (searchFrom < nodesRegion.length) {
    const idx = nodesRegion.indexOf(prefix, searchFrom);
    if (idx < 0) return null;
    // Must begin at start of region or right after newline/comma/tab/space (not inside another number/string).
    if (idx > 0) {
      const prev = nodesRegion.charCodeAt(idx - 1);
      if (prev !== 10 && prev !== 13 && prev !== 9 && prev !== 32 && prev !== 44 && prev !== 123) {
        searchFrom = idx + prefix.length;
        continue;
      }
    }
    let pos = idx + prefix.length;
    while (
      pos < nodesRegion.length &&
      (nodesRegion.charCodeAt(pos) === 32 || nodesRegion.charCodeAt(pos) === 9)
    ) {
      pos += 1;
    }
    if (nodesRegion.charCodeAt(pos) !== 61) {
      searchFrom = idx + prefix.length;
      continue;
    }
    pos += 1;
    while (
      pos < nodesRegion.length &&
      (nodesRegion.charCodeAt(pos) === 32 || nodesRegion.charCodeAt(pos) === 9)
    ) {
      pos += 1;
    }
    if (nodesRegion.charCodeAt(pos) !== 123) {
      searchFrom = idx + prefix.length;
      continue;
    }
    const closeIdx = findMatchingBrace(nodesRegion, pos);
    if (closeIdx < 0) return null;
    const candidate = nodesRegion.slice(pos + 1, closeIdx);
    // Guard against matching a nested `[id]={...}` inside `options` or `connections` by requiring `group` or `name` or `skill`.
    if (
      candidate.includes("group=") ||
      candidate.includes("group =") ||
      candidate.includes('["group"]') ||
      candidate.includes("skill=") ||
      candidate.includes("skill =") ||
      candidate.includes("name=") ||
      candidate.includes("name =")
    ) {
      return candidate;
    }
    searchFrom = closeIdx + 1;
  }
  return null;
}

function isInsideLuaStringOrCommentOnLine(text: string, pos: number): boolean {
  let lineStart = text.lastIndexOf("\n", pos - 1);
  lineStart = lineStart < 0 ? 0 : lineStart + 1;
  let inStr = false;
  for (let i = lineStart; i < pos; i += 1) {
    const ch = text.charCodeAt(i);
    if (inStr) {
      if (ch === 92) {
        i += 1;
        continue;
      }
      if (ch === 34) inStr = false;
    } else if (ch === 34) {
      inStr = true;
    } else if (ch === 45 && i + 1 < pos && text.charCodeAt(i + 1) === 45) {
      return true;
    }
  }
  return inStr;
}

/** Fast reverse-edge check: does any other node's `connections` reference `id` outside strings/comments? */
export function hasIncomingConnectionFast(nodesRegion: string, id: number): boolean {
  const idStr = String(id);
  let from = 0;
  while (from < nodesRegion.length) {
    const idx = nodesRegion.indexOf(idStr, from);
    if (idx < 0) return false;
    from = idx + idStr.length;
    const after =
      idx + idStr.length < nodesRegion.length ? nodesRegion.charCodeAt(idx + idStr.length) : 0;
    if (after >= 48 && after <= 57) continue;
    let p = idx - 1;
    while (p >= 0 && (nodesRegion.charCodeAt(p) === 32 || nodesRegion.charCodeAt(p) === 9)) p -= 1;
    if (p < 0 || nodesRegion.charCodeAt(p) !== 61) continue;
    p -= 1;
    while (p >= 0 && (nodesRegion.charCodeAt(p) === 32 || nodesRegion.charCodeAt(p) === 9)) p -= 1;
    let isIdKey = false;
    if (p >= 1 && nodesRegion.charCodeAt(p) === 100 && nodesRegion.charCodeAt(p - 1) === 105) {
      const before = p - 2 >= 0 ? nodesRegion.charCodeAt(p - 2) : 0;
      const isIdent =
        (before >= 48 && before <= 57) ||
        (before >= 65 && before <= 90) ||
        (before >= 97 && before <= 122) ||
        before === 95;
      isIdKey = !isIdent;
    } else if (p >= 5 && nodesRegion.charCodeAt(p) === 93) {
      const bracketStart = nodesRegion.lastIndexOf("[", p);
      if (bracketStart >= 0 && p - bracketStart <= 10) {
        isIdKey = nodesRegion.slice(bracketStart + 1, p).trim() === '"id"';
      }
    }
    if (isIdKey && !isInsideLuaStringOrCommentOnLine(nodesRegion, idx)) {
      return true;
    }
  }
  return false;
}

function looksLikeBalancedMultilineTableSlice(
  luaText: string,
  bodyStart: number,
  endMarker: number,
): boolean {
  const afterClose = endMarker + 3;
  if (
    afterClose < luaText.length &&
    luaText.charCodeAt(afterClose) !== 10 &&
    luaText.charCodeAt(afterClose) !== 13
  ) {
    return false;
  }
  let head = bodyStart;
  while (head < endMarker && luaText.charCodeAt(head) <= 32) head += 1;
  let tail = endMarker - 1;
  while (tail >= head && luaText.charCodeAt(tail) <= 32) tail -= 1;
  if (head > tail) return true;
  const firstCh = luaText.charCodeAt(head);
  const lastCh = luaText.charCodeAt(tail);
  const validStart =
    firstCh === 91 ||
    (firstCh >= 65 && firstCh <= 90) ||
    (firstCh >= 97 && firstCh <= 122) ||
    firstCh === 95;
  const validEnd = lastCh === 125 || lastCh === 44;
  if (!validStart || !validEnd) return false;
  // Verify the final entry line ends with balanced braces outside Lua strings.
  let lastLineStart = luaText.lastIndexOf("\n", tail);
  lastLineStart = lastLineStart < bodyStart ? bodyStart : lastLineStart + 1;
  let depth = 0;
  let inStr = false;
  for (let i = lastLineStart; i <= tail; i += 1) {
    const ch = luaText.charCodeAt(i);
    if (inStr) {
      if (ch === 92) {
        i += 1;
        continue;
      }
      if (ch === 34) inStr = false;
    } else if (ch === 34) {
      inStr = true;
    } else if (ch === 123) {
      depth += 1;
    } else if (ch === 125) {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return !inStr && depth === 0;
}

function extractTopLevelTableFast(luaText: string, key: string): string | null {
  const needle = `\n${key}={`;
  const idx = luaText.indexOf(needle);
  if (idx >= 0) {
    const bodyStart = idx + needle.length;
    if (luaText.charCodeAt(bodyStart) === 10 || luaText.charCodeAt(bodyStart) === 13) {
      const endMarker = luaText.indexOf("\n},", bodyStart);
      if (
        endMarker >= bodyStart &&
        looksLikeBalancedMultilineTableSlice(luaText, bodyStart, endMarker)
      ) {
        return luaText.slice(bodyStart, endMarker);
      }
    } else {
      const close = findMatchingBrace(luaText, bodyStart - 1);
      if (close >= bodyStart) {
        return luaText.slice(bodyStart, close);
      }
    }
  }
  return extractLuaTableBody(luaText, key, { topLevelReturn: true });
}

interface CachedByIdRegions {
  readonly key: string;
  readonly nodesBody: string;
  readonly jewelIds: ReadonlySet<number>;
}

let cachedByIdRegions: CachedByIdRegions | null = null;

export function clearByIdRegionsCache(): void {
  cachedByIdRegions = null;
}

export function getByIdRegions(
  filePath: string,
  luaText: string,
): { readonly nodesBody: string; readonly jewelIds: ReadonlySet<number> } | null {
  const key = `${filePath}::${luaText.length}`;
  if (cachedByIdRegions !== null && cachedByIdRegions.key === key) {
    return cachedByIdRegions;
  }
  const nodesBody = extractTopLevelTableFast(luaText, "nodes");
  if (nodesBody === null) {
    return null;
  }
  const jewelIds = new Set<number>();
  const jewelBody = extractTopLevelTableFast(luaText, "jewelSlots");
  if (jewelBody !== null) {
    for (const m of jewelBody.matchAll(/=\s*(\d+)/g)) {
      const n = Number.parseInt(m[1] ?? "", 10);
      if (Number.isInteger(n) && n > 0) jewelIds.add(n);
    }
  } else {
    for (const nid of parseJewelSlotsFromLua(luaText).values()) {
      jewelIds.add(nid);
    }
  }
  cachedByIdRegions = { key, nodesBody, jewelIds };
  return cachedByIdRegions;
}

export function extractConnectionIdsFast(entry: string): number[] {
  if (!entry.includes("connections")) {
    return [];
  }
  const body = extractLuaTableBody(entry, "connections");
  if (body === null) {
    return [];
  }
  const ids: number[] = [];
  RE_CONN_ID.lastIndex = 0;
  let m = RE_CONN_ID.exec(body);
  while (m !== null) {
    const n = Number.parseInt(m[1] ?? "", 10);
    if (Number.isInteger(n) && n > 0) ids.push(n);
    m = RE_CONN_ID.exec(body);
  }
  return ids;
}
