// SPDX-License-Identifier: GPL-3.0-only
import {
  extractLuaTableBody,
  forEachLuaIdBlock,
  matchingBraceEnd,
  POE2_ABYSSAL_NOTABLES_I18N,
} from "@pob4agents/game-data";

export interface D2CoreBaseMeta {
  readonly name: string;
  readonly type: string;
}

const BASE_ENTRY_RE = /itemBases\["([^"]+)"\]\s*=\s*\{/g;
const BASE_NAME_RE = /\bname\s*=\s*"([^"]+)"/;
const BASE_TYPE_RE = /\btype\s*=\s*"([^"]+)"/;
const FLAVOUR_BLOCK_RE = /\["id"\]\s*=\s*"([^"]+)"[\s\S]*?\["name"\]\s*=\s*"([^"]+)"/g;
const MOD_ENTRY_RE = /^\t\["([^"]+)"\]\s*=\s*\{([^\n]+)\},?\s*$/gm;
const MOD_QUOTED_LINE_RE = /,\s*"((?:\\.|[^"\\])+)"/g;
const MOD_NODE_TYPE_RE = /\bnodeType\s*=\s*([12])\b/;
const RUNE_KEY_RE = /^\t\["([^"]+)"\]\s*=\s*\{/gm;
const PRISM_SKILL_RE =
  /\["id"\]\s*=\s*"explicit\.stat_448592698\|(\d+)"[\s\S]*?\["text"\]\s*=\s*"\+# to Level of all ([^"]+) Skills"/g;
const NODE_NAME_RE = /\bname="([^"]+)"/;
const NODE_STRING_ID_RE = /\bstringId="([^"]+)"/;
const NODE_SKILL_RE = /\bskill=(\d+)/;

export function normalizeGemMetadataKey(rawKey: string): string {
  return rawKey
    .trim()
    .replaceAll("\\", "/")
    .replace(/^Metadata\/Items\/Gem\//i, "Metadata/Items/Gems/")
    .toLowerCase();
}

export function extractMetadataTail(rawKey: string): string {
  const norm = rawKey.trim().replaceAll("\\", "/");
  const slash = norm.lastIndexOf("/");
  return (slash >= 0 ? norm.slice(slash + 1) : norm).toLowerCase();
}

export function parseBasesLuaText(luaText: string, target: Map<string, D2CoreBaseMeta>): void {
  BASE_ENTRY_RE.lastIndex = 0;
  let match = BASE_ENTRY_RE.exec(luaText);
  while (match !== null) {
    const metaId = match[1];
    const braceStart = match.index + match[0].length - 1;
    const braceEnd = matchingBraceEnd(luaText, braceStart);
    if (braceEnd < 0) break;
    if (metaId !== undefined) {
      const body = luaText.slice(braceStart + 1, braceEnd);
      const name = BASE_NAME_RE.exec(body)?.[1];
      const type = BASE_TYPE_RE.exec(body)?.[1] ?? "";
      if (name !== undefined && name.length > 0) {
        target.set(metaId.toLowerCase(), { name, type });
      }
    }
    BASE_ENTRY_RE.lastIndex = braceEnd + 1;
    match = BASE_ENTRY_RE.exec(luaText);
  }
}

export function parseFlavourTextLua(luaText: string): Map<string, string> {
  const out = new Map<string, string>();
  FLAVOUR_BLOCK_RE.lastIndex = 0;
  let m = FLAVOUR_BLOCK_RE.exec(luaText);
  while (m !== null) {
    const id = m[1];
    const name = m[2];
    if (id !== undefined && name !== undefined) {
      out.set(id, name);
      out.set(id.toLowerCase(), name);
    }
    m = FLAVOUR_BLOCK_RE.exec(luaText);
  }
  return out;
}

function unescapeLuaString(raw: string): string {
  if (!raw.includes("\\")) return raw;
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charAt(i);
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw.charAt(i + 1);
      if (next === '"') out += '"';
      else if (next === "'") out += "'";
      else if (next === "\\") out += "\\";
      else if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else out += next;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

export function parseModTableLua(
  luaText: string,
  target: Map<string, readonly string[]>,
  jewelRadiusNodeTypeByModId?: Map<string, 1 | 2>,
): void {
  MOD_ENTRY_RE.lastIndex = 0;
  let m = MOD_ENTRY_RE.exec(luaText);
  while (m !== null) {
    const modId = m[1];
    const body = m[2];
    if (modId !== undefined && body !== undefined) {
      if (!target.has(modId)) {
        const statOrderIdx = body.indexOf("statOrder");
        const head = statOrderIdx >= 0 ? body.slice(0, statOrderIdx) : body;
        const lines: string[] = [];
        MOD_QUOTED_LINE_RE.lastIndex = 0;
        let lm = MOD_QUOTED_LINE_RE.exec(head);
        while (lm !== null) {
          if (lm[1] !== undefined) {
            lines.push(unescapeLuaString(lm[1]));
          }
          lm = MOD_QUOTED_LINE_RE.exec(head);
        }
        if (lines.length > 0) {
          target.set(modId, lines);
        }
      }
      if (
        jewelRadiusNodeTypeByModId !== undefined &&
        !jewelRadiusNodeTypeByModId.has(modId) &&
        (modId.includes("JewelRadius") || modId.includes("AbyssModRadiusJewel"))
      ) {
        const nt = MOD_NODE_TYPE_RE.exec(body)?.[1];
        if (nt === "1" || nt === "2") {
          jewelRadiusNodeTypeByModId.set(modId, nt === "1" ? 1 : 2);
        }
      }
    }
    m = MOD_ENTRY_RE.exec(luaText);
  }
}

export function parseTradeSiteSpecificSkillsLua(luaText: string): Map<number, string> {
  const out = new Map<number, string>();
  PRISM_SKILL_RE.lastIndex = 0;
  let m = PRISM_SKILL_RE.exec(luaText);
  while (m !== null) {
    const rawId = m[1];
    const skillName = m[2];
    if (rawId !== undefined && skillName !== undefined) {
      out.set(Number.parseInt(rawId, 10), skillName);
    }
    m = PRISM_SKILL_RE.exec(luaText);
  }
  return out;
}

export function parseModRunesNamesLua(luaText: string): Set<string> {
  const out = new Set<string>();
  RUNE_KEY_RE.lastIndex = 0;
  let m = RUNE_KEY_RE.exec(luaText);
  while (m !== null) {
    if (m[1] !== undefined) out.add(m[1]);
    m = RUNE_KEY_RE.exec(luaText);
  }
  return out;
}

export function mergeAbyssalNotableLookups(
  nodeNameByHash: Map<number, string>,
  notableByStringId: Map<string, string>,
): void {
  for (const ab of POE2_ABYSSAL_NOTABLES_I18N) {
    if (!nodeNameByHash.has(ab.hash)) nodeNameByHash.set(ab.hash, ab.en);
    const sid = ab.id.toLowerCase();
    if (!notableByStringId.has(sid)) notableByStringId.set(sid, ab.en);
  }
}

export function parseTreeNodeLookupsLua(luaText: string): {
  readonly notableByStringId: Map<string, string>;
  readonly nodeNameByHash: Map<number, string>;
} {
  const notableByStringId = new Map<string, string>();
  const nodeNameByHash = new Map<number, string>();
  const nodesBody = extractLuaTableBody(luaText, "nodes", { topLevelReturn: true });
  if (nodesBody === null) {
    mergeAbyssalNotableLookups(nodeNameByHash, notableByStringId);
    return { notableByStringId, nodeNameByHash };
  }
  forEachLuaIdBlock(nodesBody, (id, block) => {
    const name = NODE_NAME_RE.exec(block)?.[1]?.trim();
    if (name === undefined || name.length === 0) return;
    const skillMatch = NODE_SKILL_RE.exec(block)?.[1];
    const hash = skillMatch !== undefined ? Number.parseInt(skillMatch, 10) : id;
    if (Number.isFinite(hash)) {
      nodeNameByHash.set(hash, name);
    }
    const sid = NODE_STRING_ID_RE.exec(block)?.[1]?.trim();
    if (sid !== undefined && sid.length > 0) {
      notableByStringId.set(sid.toLowerCase(), name);
    }
  });
  mergeAbyssalNotableLookups(nodeNameByHash, notableByStringId);
  return { notableByStringId, nodeNameByHash };
}
