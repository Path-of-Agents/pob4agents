// SPDX-License-Identifier: GPL-3.0-only
import { hasPrototypePollutionKey } from "@pob4agents/core";
import {
  extractLuaReturnTableBody,
  extractLuaTableBody,
  luaTopLevelFields,
  matchingBraceEnd,
  stripLuaComments,
} from "../lua/lua_table.js";
import { unescapeLuaString } from "./lua_parsers.js";

export interface BloodmarkedModRecord {
  readonly id: string;
  readonly type: string;
  readonly affix: string;
  readonly level: number;
  readonly group: string;
  readonly stats: readonly string[];
  readonly weightKey: readonly string[];
  readonly weightVal: readonly number[];
  readonly applicableSlots: readonly string[];
  readonly modTags: readonly string[];
}

export interface CharmEmpowermentRecord {
  readonly charmKey: string;
  readonly stats: readonly string[];
}

const QUOTED_LITERAL_RE = /^"((?:\\[\s\S]|[^"\\])*)"$/;
const ENTRY_KEY_OPEN_RE = /\[\s*"((?:\\[\s\S]|[^"\\])*)"\s*\]\s*=\s*\{/g;
const KEY_STRING_PAIR_RE = /^\[\s*"((?:\\[\s\S]|[^"\\])*)"\s*\]\s*=\s*"((?:\\[\s\S]|[^"\\])*)"$/;

function matchTopStringField(topBlock: string, field: string): string | undefined {
  const re = new RegExp(
    `(?:\\[\\s*"${field}"\\s*\\]|\\b${field}\\b)\\s*=\\s*"((?:\\\\[\\s\\S]|[^"\\\\])*)"`,
  );
  const raw = re.exec(topBlock)?.[1];
  return raw !== undefined ? unescapeLuaString(raw) : undefined;
}

function matchTopNumberField(topBlock: string, field: string): number | undefined {
  const re = new RegExp(`(?:\\[\\s*"${field}"\\s*\\]|\\b${field}\\b)\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`);
  const raw = re.exec(topBlock)?.[1];
  if (raw === undefined) {
    return undefined;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function splitTopLevelCommaItems(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  let quote: string | null = null;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote !== null) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "{" || ch === "[" || ch === "(") {
      depth += 1;
    } else if (ch === "}" || ch === "]" || ch === ")") {
      if (depth > 0) {
        depth -= 1;
      }
    } else if ((ch === "," || ch === ";") && depth === 0) {
      const part = body.slice(start, i).trim();
      if (part.length > 0) {
        out.push(part);
      }
      start = i + 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail.length > 0) {
    out.push(tail);
  }
  return out;
}

function parseQuotedStringList(body: string | null): string[] {
  if (body === null || body.trim().length === 0) {
    return [];
  }
  const out: string[] = [];
  for (const entry of splitTopLevelCommaItems(body)) {
    const m = QUOTED_LITERAL_RE.exec(entry.trim());
    if (m?.[1] !== undefined) {
      out.push(unescapeLuaString(m[1]));
    }
  }
  return out;
}

function parseNumberList(body: string | null): number[] {
  if (body === null || body.trim().length === 0) {
    return [];
  }
  const out: number[] = [];
  for (const entry of splitTopLevelCommaItems(body)) {
    const cleaned = entry.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
      const n = Number(cleaned);
      if (Number.isFinite(n)) {
        out.push(n);
      }
    }
  }
  return out;
}

function parsePositionalStats(block: string): string[] {
  const stats: string[] = [];
  for (const entry of splitTopLevelCommaItems(block)) {
    const m = QUOTED_LITERAL_RE.exec(entry.trim());
    if (m?.[1] !== undefined) {
      const line = unescapeLuaString(m[1]).trim();
      if (line.length > 0) {
        stats.push(line);
      }
    }
  }
  return stats;
}

function isSafeRecordKey(key: string): boolean {
  if (key.length === 0) {
    return false;
  }
  return !hasPrototypePollutionKey(Object.defineProperty({}, key, { value: 0 }));
}

/**
 * Pure parser for PoB2 `v0.27.0+` `Data/ModBloodmarked.lua` (Conqueror / Bloodmarked suffix pool).
 */
export function parseModBloodmarkedLuaText(source: string): BloodmarkedModRecord[] {
  const rawBody = extractLuaReturnTableBody(source, { allowBareTable: true });
  if (rawBody === null) {
    return [];
  }
  const body = stripLuaComments(rawBody);
  const byId = new Map<string, BloodmarkedModRecord>();
  const re = new RegExp(ENTRY_KEY_OPEN_RE.source, "g");
  let pos = 0;

  while (pos < body.length) {
    re.lastIndex = pos;
    const match = re.exec(body);
    if (match === null || match[1] === undefined) {
      break;
    }
    const id = unescapeLuaString(match[1]).trim();
    const openIdx = match.index + match[0].length - 1;
    const closeIdx = matchingBraceEnd(body, openIdx);
    if (closeIdx <= openIdx) {
      break;
    }
    const block = body.slice(openIdx + 1, closeIdx);
    const topBlock = luaTopLevelFields(block);
    const stats = parsePositionalStats(block);
    if (id.length > 0 && stats.length > 0) {
      const weightKey = parseQuotedStringList(extractLuaTableBody(block, "weightKey"));
      const weightVal = parseNumberList(extractLuaTableBody(block, "weightVal"));
      const applicableSlots: string[] = [];
      for (let i = 0; i < weightKey.length; i += 1) {
        const key = weightKey[i];
        const val = weightVal[i] ?? 0;
        if (key !== undefined && key !== "default" && val > 0 && !applicableSlots.includes(key)) {
          applicableSlots.push(key);
        }
      }
      const modTags = parseQuotedStringList(extractLuaTableBody(block, "modTags"));
      byId.set(id, {
        id,
        type: matchTopStringField(topBlock, "type") ?? "Suffix",
        affix: matchTopStringField(topBlock, "affix") ?? "",
        level: Math.trunc(matchTopNumberField(topBlock, "level") ?? 1),
        group: matchTopStringField(topBlock, "group") ?? "",
        stats,
        weightKey,
        weightVal,
        applicableSlots,
        modTags,
      });
    }
    pos = closeIdx + 1;
  }

  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Pure parser for PoB2 `Data/RenamedBases_1_0.lua` (`["Pre-1.0 Base"] = "1.0 Base"`).
 * Strips Lua comments first so commented-out reused names are never imported.
 */
export function parseRenamedBasesLuaText(source: string): Readonly<Record<string, string>> {
  const rawBody = extractLuaReturnTableBody(source, { allowBareTable: true });
  if (rawBody === null) {
    return {};
  }
  const body = stripLuaComments(rawBody);
  const pairs = new Map<string, string>();
  for (const entry of splitTopLevelCommaItems(body)) {
    const m = KEY_STRING_PAIR_RE.exec(entry.trim());
    if (m?.[1] === undefined || m[2] === undefined) {
      continue;
    }
    const legacy = unescapeLuaString(m[1]).trim();
    const current = unescapeLuaString(m[2]).trim();
    if (legacy.length > 0 && current.length > 0 && isSafeRecordKey(legacy)) {
      pairs.set(legacy, current);
    }
  }
  const sorted = [...pairs.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  return Object.fromEntries(sorted);
}

/**
 * Pure parser for PoB2 `v0.27.0+` `Data/CharmEmpowerments.lua`
 * (`["amethyst charm"] = { "+20% to Chaos Resistance", ... }`).
 */
export function parseCharmEmpowermentsLuaText(source: string): CharmEmpowermentRecord[] {
  const rawBody = extractLuaReturnTableBody(source, { allowBareTable: true });
  if (rawBody === null) {
    return [];
  }
  const body = stripLuaComments(rawBody);
  const byKey = new Map<string, CharmEmpowermentRecord>();
  const re = new RegExp(ENTRY_KEY_OPEN_RE.source, "g");
  let pos = 0;

  while (pos < body.length) {
    re.lastIndex = pos;
    const match = re.exec(body);
    if (match === null || match[1] === undefined) {
      break;
    }
    const charmKey = unescapeLuaString(match[1]).trim().toLowerCase();
    const openIdx = match.index + match[0].length - 1;
    const closeIdx = matchingBraceEnd(body, openIdx);
    if (closeIdx <= openIdx) {
      break;
    }
    const block = body.slice(openIdx + 1, closeIdx);
    const stats = parseQuotedStringList(block)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (charmKey.length > 0 && stats.length > 0) {
      byKey.set(charmKey, { charmKey, stats });
    }
    pos = closeIdx + 1;
  }

  return [...byKey.values()].sort((a, b) => a.charmKey.localeCompare(b.charmKey));
}
