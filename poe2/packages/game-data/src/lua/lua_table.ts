// SPDX-License-Identifier: GPL-3.0-only
import { escapeRegExp } from "@pob4agents/core";

// Skip Lua long comments (`--[[...]]`, `--[=[...]=]`), line comments, long-bracket strings
// (`[[...]]`, `[=[...]=]`), and quoted strings (`\\[\s\S]` keeps escaped newlines inside).
// Not global: every scan takes its own copy from luaTokenScanner, so no two scans share lastIndex.
const LUA_SCAN_RE =
  /--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[{}]/;
const LUA_RETURN_SCAN_RE =
  /--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\breturn\b|[{}]|[^\s]/;
const KEYED_INT_RE = /\[\s*(\d+)\s*\]\s*=\s*(\d+)/g;
const BARE_INT_RE = /\b(\d+)\b/g;
const LUA_ID_ENTRY_RE = /\[\s*(\d+)\s*\]\s*=\s*\{/g;
const RE_KEYED_INT_TAIL = /\[\s*(\d+)\s*\]\s*=\s*$/;
const RE_KEYED_DQUOTE_TAIL = /\[\s*"((?:\\[\s\S]|[^"\\])*)"\s*\]\s*=\s*$/;
const RE_KEYED_SQUOTE_TAIL = /\[\s*'((?:\\[\s\S]|[^'\\])*)'\s*\]\s*=\s*$/;
const RE_KEYED_IDENT_TAIL = /(?:^|[^A-Za-z0-9_])([A-Za-z_][A-Za-z0-9_]*)\s*=\s*$/;

export type LuaTableEntryKey =
  | { readonly kind: "int"; readonly id: number }
  | { readonly kind: "string"; readonly rawKey: string; readonly quoted: boolean };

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
 * Call `visit` for each direct child table entry (`[N] = { ... }`, `["str"] = { ... }`,
 * or `ident = { ... }`) of a Lua table body, skipping nested tables, strings, and comments.
 */
export function forEachLuaKeyedBlock(
  tableBody: string,
  visit: (key: LuaTableEntryKey, block: string) => void,
): void {
  const scan = luaTokenScanner();
  let depth = 0;
  let prevEnd = 0;
  let entryKey: LuaTableEntryKey | null = null;
  let entryStart = -1;

  for (let m = scan.exec(tableBody); m !== null; m = scan.exec(tableBody)) {
    const tok = m[0];
    const startIdx = m.index;
    const endIdx = startIdx + tok.length;
    if (tok === "{") {
      if (depth === 0) {
        const prefix = stripLuaComments(tableBody.slice(prevEnd, startIdx));
        const intM = RE_KEYED_INT_TAIL.exec(prefix);
        if (intM?.[1] !== undefined) {
          entryKey = { kind: "int", id: Number.parseInt(intM[1], 10) };
        } else {
          const dqM = RE_KEYED_DQUOTE_TAIL.exec(prefix);
          if (dqM?.[1] !== undefined) {
            entryKey = { kind: "string", rawKey: dqM[1], quoted: true };
          } else {
            const sqM = RE_KEYED_SQUOTE_TAIL.exec(prefix);
            if (sqM?.[1] !== undefined) {
              entryKey = { kind: "string", rawKey: sqM[1], quoted: true };
            } else {
              const idM = RE_KEYED_IDENT_TAIL.exec(prefix);
              entryKey =
                idM?.[1] !== undefined ? { kind: "string", rawKey: idM[1], quoted: false } : null;
            }
          }
        }
        entryStart = endIdx;
      }
      depth += 1;
    } else if (tok === "}") {
      if (depth === 0) {
        return;
      }
      depth -= 1;
      if (depth === 0) {
        if (entryKey !== null && entryStart >= 0) {
          visit(entryKey, tableBody.slice(entryStart, startIdx));
        }
        entryKey = null;
        entryStart = -1;
        prevEnd = endIdx;
      }
    }
  }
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
 * Extract the body of a top-level Lua `return { ... }` table using the Lua token scanner
 * (skipping line/long comments and quoted/long-bracket string literals so embedded `return {`
 * text can never hijack table extraction).
 */
export function extractLuaReturnTableBody(
  text: string,
  options: { readonly allowBareTable?: boolean | undefined } = {},
): string | null {
  const scan = new RegExp(LUA_RETURN_SCAN_RE.source, "g");
  let depth = 0;
  let afterReturn = false;
  let firstTopLevelBrace = -1;
  for (let m = scan.exec(text); m !== null; m = scan.exec(text)) {
    const tok = m[0];
    if (tok.startsWith("--")) {
      continue;
    }
    if (tok === "{") {
      if (depth === 0) {
        if (afterReturn) {
          const endIdx = matchingBraceEnd(text, m.index);
          return endIdx > m.index ? text.slice(m.index + 1, endIdx) : text.slice(m.index + 1);
        }
        if (firstTopLevelBrace < 0) {
          firstTopLevelBrace = m.index;
        }
      }
      depth += 1;
      afterReturn = false;
    } else if (tok === "}") {
      if (depth > 0) {
        depth -= 1;
      }
      afterReturn = false;
    } else if (tok === "return" && depth === 0) {
      afterReturn = true;
    } else {
      afterReturn = false;
    }
  }
  if (options.allowBareTable === true && firstTopLevelBrace >= 0) {
    const endIdx = matchingBraceEnd(text, firstTopLevelBrace);
    return endIdx > firstTopLevelBrace
      ? text.slice(firstTopLevelBrace + 1, endIdx)
      : text.slice(firstTopLevelBrace + 1);
  }
  return null;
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
    const retBody = extractLuaReturnTableBody(text);
    if (retBody === null) {
      return null;
    }
    scope = retBody;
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
