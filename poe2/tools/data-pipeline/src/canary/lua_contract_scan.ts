// SPDX-License-Identifier: GPL-3.0-only

export interface ItemsTabSlotContract {
  readonly baseSlots: readonly string[];
  readonly characterRuneSlots: readonly string[];
  readonly charmSlotCount: number;
  readonly coinSlotCount: number;
  readonly maxWeaponSets: number;
}

function matchLongBracket(text: string, pos: number): number {
  if (text[pos] !== "[") return -1;
  let i = pos + 1;
  while (i < text.length && text[i] === "=") i += 1;
  return text[i] === "[" ? i - pos - 1 : -1;
}

function skipLongBracket(text: string, pos: number, eqCount: number): number {
  const closeToken = `]${"=".repeat(eqCount)}]`;
  const endIdx = text.indexOf(closeToken, pos + eqCount + 2);
  return endIdx === -1 ? text.length : endIdx + closeToken.length;
}

function skipLuaToken(text: string, pos: number): number {
  const ch = text[pos];
  if (ch === "-" && text[pos + 1] === "-") {
    const eq = matchLongBracket(text, pos + 2);
    if (eq >= 0) return skipLongBracket(text, pos + 2, eq);
    const nl = text.indexOf("\n", pos + 2);
    return nl === -1 ? text.length : nl + 1;
  }
  if (ch === '"' || ch === "'") {
    let i = pos + 1;
    while (i < text.length) {
      if (text[i] === "\\") i += 2;
      else if (text[i] === ch) return i + 1;
      else i += 1;
    }
    return text.length;
  }
  const eq = matchLongBracket(text, pos);
  return eq >= 0 ? skipLongBracket(text, pos, eq) : pos;
}

/** Extract inner body of a Lua `{ ... }` table starting at the `{` matched by `anchorRe`. */
function extractLuaTableBody(luaText: string, anchorRe: RegExp): string | null {
  const match = anchorRe.exec(luaText);
  if (match === null) return null;
  const openPos = match.index + match[0].lastIndexOf("{");
  if (openPos < 0 || luaText[openPos] !== "{") return null;
  let depth = 0;
  for (let i = openPos; i < luaText.length; ) {
    const next = skipLuaToken(luaText, i);
    if (next > i) {
      i = next;
      continue;
    }
    if (luaText[i] === "{") depth += 1;
    else if (luaText[i] === "}") {
      depth -= 1;
      if (depth === 0) return luaText.slice(openPos + 1, i);
    }
    i += 1;
  }
  return null;
}

/** Parse top-level keys of `local metaGemConfigs = { ... }` in `Modules/CalcTriggers.lua`. */
export function extractMetaGemConfigKeys(calcTriggersLua: string): readonly string[] {
  const body = extractLuaTableBody(calcTriggersLua, /\blocal\s+metaGemConfigs\s*=\s*\{/);
  if (body === null) return [];
  const keys = new Set<string>();
  let depth = 0;
  for (let i = 0; i < body.length; ) {
    if (depth === 0 && body[i] === "[") {
      const m = /^\[\s*["']([^"']+)["']\s*\]\s*=/.exec(body.slice(i));
      if (m?.[1] !== undefined) {
        keys.add(m[1]);
        i += m[0].length;
        continue;
      }
    }
    const next = skipLuaToken(body, i);
    if (next > i) {
      i = next;
      continue;
    }
    const ch = body[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0 && ch !== undefined && /[A-Za-z_]/.test(ch)) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(body.slice(i));
      if (m?.[1] !== undefined) {
        keys.add(m[1]);
        i += m[0].length;
        continue;
      }
    }
    i += 1;
  }
  return [...keys].sort((a, b) => a.localeCompare(b));
}

/** Extract equipment, charm, coin, character rune, and weapon-set slot contracts from `ItemsTab.lua`. */
export function extractItemsTabSlotContract(itemsTabLua: string): ItemsTabSlotContract {
  const baseBody = extractLuaTableBody(itemsTabLua, /\blocal\s+baseSlots\s*=\s*\{/);
  const baseSlots: string[] = [];
  if (baseBody !== null) {
    for (let i = 0; i < baseBody.length; ) {
      const ch = baseBody[i];
      if (ch === '"' || ch === "'") {
        const end = skipLuaToken(baseBody, i);
        baseSlots.push(baseBody.slice(i + 1, end - 1).replace(/\\(["'\\])/g, "$1"));
        i = end;
        continue;
      }
      const next = skipLuaToken(baseBody, i);
      i = next > i ? next : i + 1;
    }
  }
  const runeBody = extractLuaTableBody(itemsTabLua, /\blocal\s+characterRuneSlotList\s*=\s*\{/);
  const characterRuneSlots: string[] = [];
  if (runeBody !== null) {
    for (const m of runeBody.matchAll(/\{\s*["']([^"']+)["']/g)) {
      if (m[1] !== undefined) characterRuneSlots.push(m[1].replace(/\\(["'\\])/g, "$1"));
    }
  }
  const wsLoop = /for\s+set\s*=\s*2\s*,\s*(\d+)\s+do/.exec(itemsTabLua);
  const parsedWs = wsLoop?.[1] !== undefined ? Number.parseInt(wsLoop[1], 10) : 2;
  return {
    baseSlots,
    characterRuneSlots,
    charmSlotCount: baseSlots.filter((s) => /^Charm \d+$/.test(s)).length,
    coinSlotCount: baseSlots.filter((s) => /^Prospero's Coin \d+$/.test(s)).length,
    maxWeaponSets: Number.isInteger(parsedWs) && parsedWs >= 2 ? parsedWs : 2,
  };
}
