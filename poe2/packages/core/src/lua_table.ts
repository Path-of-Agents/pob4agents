// SPDX-License-Identifier: GPL-3.0-only
import { escapeRegExp } from "./text.js";

// Skip Lua long comments (`--[[...]]`, `--[=[...]=]`), line comments, long-bracket strings
// (`[[...]]`, `[=[...]=]`), and quoted strings (`\\[\s\S]` keeps escaped newlines inside).
// Not global: every scan takes its own copy from luaTokenScanner, so no two scans share lastIndex.
const LUA_SCAN_RE =
  /--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[{}]/;
const LUA_RETURN_RE = /\breturn\s*\{/;
const KEYED_INT_RE = /\[\s*(\d+)\s*\]\s*=\s*(\d+)/g;
const BARE_INT_RE = /\b(\d+)\b/g;
const LUA_ID_ENTRY_RE = /\[\s*(\d+)\s*\]\s*=\s*\{/g;

/** A fresh global scanner over Lua text yielding strings, `--` comments, `{` and `}` as tokens. */
export function luaTokenScanner(): RegExp {
  return new RegExp(LUA_SCAN_RE.source, "g");
}

/**
 * Strip Lua line (`-- ...`) and long-bracket (`--[=[...]=]`) comments while leaving
 * quoted strings and long-bracket string literals untouched.
 */
export function stripLuaComments(text: string): string {
  const scan = luaTokenScanner();
  let out = "";
  let copyFrom = 0;
  for (let m = scan.exec(text); m !== null; m = scan.exec(text)) {
    const tok = m[0];
    if (tok.startsWith("--")) {
      out += text.slice(copyFrom, m.index);
      if (tok.includes("\n")) {
        out += tok.replace(/[^\r\n]/g, " ");
      }
      copyFrom = m.index + tok.length;
    }
  }
  return copyFrom === 0 ? text : out + text.slice(copyFrom);
}

/** Index of the `}` closing the table opened at `braceStart`, skipping strings and comments. */
export function matchingBraceEnd(text: string, braceStart: number): number {
  const scan = luaTokenScanner();
  scan.lastIndex = braceStart;
  let depth = 0;
  for (let m = scan.exec(text); m !== null; m = scan.exec(text)) {
    if (m[0] === "{") {
      depth += 1;
    } else if (m[0] === "}") {
      depth -= 1;
      if (depth === 0) {
        return m.index;
      }
    }
  }
  return -1;
}

/**
 * A table entry's own fields with every nested table emptied (`k={...}` becomes `k={}`), so a
 * key inside `connections`, `options` or `stats` never shadows the entry's key of the same name.
 */
export function luaTopLevelFields(block: string): string {
  const scan = luaTokenScanner();
  let out = "";
  let depth = 0;
  let copyFrom = 0;
  for (let m = scan.exec(block); m !== null; m = scan.exec(block)) {
    if (m[0] === "{") {
      if (depth === 0) {
        out += block.slice(copyFrom, m.index + 1);
      }
      depth += 1;
    } else if (m[0] === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        copyFrom = m.index;
      }
    }
  }
  return depth === 0 ? out + block.slice(copyFrom) : out;
}

/**
 * Call `visit` for each `[id] = { ... }` entry of a Lua table body (such as tree.lua `nodes`),
 * with the text inside the entry's braces. Stops at the first entry that does not close.
 */
export function forEachLuaIdBlock(
  tableBody: string,
  visit: (id: number, block: string) => void,
): void {
  const entry = new RegExp(LUA_ID_ENTRY_RE.source, "g");
  let pos = 0;
  while (pos < tableBody.length) {
    entry.lastIndex = pos;
    const match = entry.exec(tableBody);
    if (match === null || match[1] === undefined) {
      return;
    }
    const braceStart = match.index + match[0].length - 1;
    const end = matchingBraceEnd(tableBody, braceStart);
    if (end < 0) {
      return;
    }
    visit(Number.parseInt(match[1], 10), tableBody.slice(braceStart + 1, end));
    pos = end + 1;
  }
}

/**
 * Extract a direct child Lua table `key = { ... }` without descending into nested tables.
 * When `topLevelReturn` is true, enters the outer `return { ... }` first so only depth-1
 * keys (e.g. top-level `nodes`, `classes`, `jewelSlots`) match, never `groups[N].nodes`.
 */
export function extractLuaTableBody(
  text: string,
  key: string,
  options: { readonly topLevelReturn?: boolean | undefined } = {},
): string | null {
  const topLevelReturn = options.topLevelReturn ?? false;
  let scope = text;
  if (topLevelReturn) {
    const retMatch = LUA_RETURN_RE.exec(text);
    if (retMatch === null) {
      return null;
    }
    scope = text.slice(retMatch.index + retMatch[0].length);
  }

  const keyPat = new RegExp(
    `(?:\\[\\s*"${escapeRegExp(key)}"\\s*\\]|\\b${escapeRegExp(key)}\\b)\\s*=\\s*$`,
  );
  const windowLen = key.length + 24;
  let depth = 0;
  let matchStart: number | null = null;
  let prevBraceEnd = 0;

  const scan = luaTokenScanner();
  let tokMatch = scan.exec(scope);
  while (tokMatch !== null) {
    const tok = tokMatch[0];
    const startIdx = tokMatch.index;
    const endIdx = startIdx + tok.length;

    if (tok === "{") {
      if (depth === 0 && matchStart === null) {
        const prefix = scope.slice(Math.max(prevBraceEnd, startIdx - windowLen), startIdx);
        if (keyPat.test(prefix)) {
          matchStart = endIdx;
        }
      }
      depth += 1;
    } else if (tok === "}") {
      if (depth === 0) {
        if (topLevelReturn) {
          return null;
        }
        tokMatch = scan.exec(scope);
        continue;
      }
      depth -= 1;
      if (depth === 0) {
        if (matchStart !== null) {
          return scope.slice(matchStart, startIdx);
        }
        prevBraceEnd = endIdx;
      }
    }
    tokMatch = scan.exec(scope);
  }
  return null;
}

export function splitTopLevelLuaEntries(tableBody: string): string[] {
  const entries: string[] = [];
  let depth = 0;
  let entryStart: number | null = null;

  const scan = luaTokenScanner();
  let tokMatch = scan.exec(tableBody);
  while (tokMatch !== null) {
    const tok = tokMatch[0];
    const startIdx = tokMatch.index;
    const endIdx = startIdx + tok.length;
    if (tok === "{") {
      if (depth === 0) {
        entryStart = endIdx;
      }
      depth += 1;
    } else if (tok === "}") {
      if (depth === 0) {
        break;
      }
      depth -= 1;
      if (depth === 0 && entryStart !== null) {
        entries.push(tableBody.slice(entryStart, startIdx));
        entryStart = null;
      }
    }
    tokMatch = scan.exec(tableBody);
  }
  return entries;
}

export function parseLuaIntTable(body: string): Map<number, number> {
  const out = new Map<number, number>();
  KEYED_INT_RE.lastIndex = 0;
  let keyedMatch = KEYED_INT_RE.exec(body);
  let foundKeyed = false;
  while (keyedMatch !== null) {
    const k = keyedMatch[1];
    const v = keyedMatch[2];
    if (k !== undefined && v !== undefined) {
      out.set(Number.parseInt(k, 10), Number.parseInt(v, 10));
      foundKeyed = true;
    }
    keyedMatch = KEYED_INT_RE.exec(body);
  }
  if (foundKeyed) {
    return out;
  }

  let idx = 1;
  BARE_INT_RE.lastIndex = 0;
  let bareMatch = BARE_INT_RE.exec(body);
  while (bareMatch !== null) {
    const v = bareMatch[1];
    if (v !== undefined) {
      out.set(idx, Number.parseInt(v, 10));
      idx += 1;
    }
    bareMatch = BARE_INT_RE.exec(body);
  }
  return out;
}
