// SPDX-License-Identifier: GPL-3.0-only
import { decodeXmlEntities } from "@pob4agents/build-import";
import { type GameDataStore, getGameDataStore } from "@pob4agents/game-store";

export type WeaponHandKind = "empty" | "1h" | "2h" | "bow" | "offhand" | "unknown";

export interface CompareSlotPlanOptions {
  readonly engineDir?: string | undefined;
  readonly baseHandKindMap?: ReadonlyMap<string, WeaponHandKind> | undefined;
}

export interface ParsedItemRequirements {
  readonly level: number;
  readonly str: number;
  readonly dex: number;
  readonly int: number;
}

const ITEM_META_LINE_RE =
  /^(?:Rarity|Item Class|Unique ID|Item Level|Quality|Sockets|LevelReq|Requires|Implicits|Variant|Selected Variant|Crafted|Prefix|Suffix|Radius|Limited to|Armour|Evasion|Energy Shield|Ward|Runic Ward|Block|Physical Damage|Elemental Damage|Chaos Damage|Critical|Attacks per Second|----)/i;

const TWO_HAND_CLASS_RE =
  /\b(?:crossbows?|quarterstaves|quarterstaff|staves|staff|warstaves|warstaff|two hand|two-hand|talismans?|fishing rods?|traps?)\b/i;
const BOW_CLASS_RE = /\bbows?\b/i;
const ONE_HAND_CLASS_RE =
  /\b(?:wands?|sceptres?|daggers?|claws?|spears?|flails?|one hand|one-hand)\b/i;
const OFFHAND_CLASS_RE = /\b(?:shields?|bucklers?|targes?|foci|focus|quivers?)\b/i;

const SLUG_TO_HAND_KIND: Readonly<Record<string, WeaponHandKind>> = {
  Bows: "bow",
  Crossbows: "2h",
  Fishing_Rods: "2h",
  Quarterstaves: "2h",
  Staves: "2h",
  Talismans: "2h",
  Traps: "2h",
  Two_Hand_Axes: "2h",
  Two_Hand_Maces: "2h",
  Two_Hand_Swords: "2h",
  Claws: "1h",
  Daggers: "1h",
  Flails: "1h",
  One_Hand_Axes: "1h",
  One_Hand_Maces: "1h",
  One_Hand_Swords: "1h",
  Sceptres: "1h",
  Spears: "1h",
  Wands: "1h",
  Bucklers: "offhand",
  Foci: "offhand",
  Quivers: "offhand",
  Shields_str: "offhand",
  Shields_str_dex: "offhand",
  Shields_str_int: "offhand",
};

const BASE_HAND_KIND_CACHE = new WeakMap<GameDataStore, ReadonlyMap<string, WeaponHandKind>>();

export function getBaseHandKindMap(
  options?: CompareSlotPlanOptions,
): ReadonlyMap<string, WeaponHandKind> {
  if (options?.baseHandKindMap !== undefined) return options.baseHandKindMap;
  try {
    const store = getGameDataStore(
      options?.engineDir !== undefined ? { engineDir: options.engineDir } : {},
    );
    const cached = BASE_HAND_KIND_CACHE.get(store);
    if (cached !== undefined) return cached;
    const map = new Map<string, WeaponHandKind>();
    for (const [baseName, slug] of Object.entries(store.getEnBases())) {
      if (Object.hasOwn(SLUG_TO_HAND_KIND, slug)) {
        const kind = SLUG_TO_HAND_KIND[slug];
        if (kind !== undefined) map.set(baseName.trim().toLowerCase(), kind);
      }
    }
    BASE_HAND_KIND_CACHE.set(store, map);
    return map;
  } catch {
    return new Map();
  }
}

export function stripXmlTagsLinear(inner: string): string {
  let out = "";
  let pos = 0;
  const len = inner.length;
  while (pos < len) {
    const open = inner.indexOf("<", pos);
    if (open < 0) {
      out += inner.slice(pos);
      break;
    }
    out += inner.slice(pos, open);
    const close = inner.indexOf(">", open + 1);
    if (close < 0) {
      out += inner.slice(open);
      break;
    }
    pos = close + 1;
  }
  return out;
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiAlphaNum(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function isAsciiSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 13 || code === 10;
}

function parseLeadingUint(text: string): number {
  let i = 0;
  const len = text.length;
  while (i < len && isAsciiSpace(text.charCodeAt(i))) i += 1;
  const start = i;
  while (i < len && isAsciiDigit(text.charCodeAt(i))) i += 1;
  return i > start ? Number.parseInt(text.slice(start, i), 10) : 0;
}

function extractRequiresTail(line: string): string | null {
  const lower = line.toLowerCase();
  const len = lower.length;
  let pos = 0;
  while (pos < len) {
    const idx = lower.indexOf("requires", pos);
    if (idx < 0) return null;
    const beforeOk = idx === 0 || !isAsciiAlphaNum(lower.charCodeAt(idx - 1));
    const afterIdx = idx + 8;
    const afterOk = afterIdx < len && !isAsciiAlphaNum(lower.charCodeAt(afterIdx));
    if (beforeOk && afterOk) {
      return line.slice(afterIdx);
    }
    pos = idx + 8;
  }
  return null;
}

function scanRequiresTailLinear(
  rest: string,
  acc: { level: number; str: number; dex: number; int: number },
): void {
  const lower = rest.toLowerCase();
  const len = lower.length;
  let i = 0;
  let cachedCloseIdx = -2;
  let cachedAfterCloseIdx = -1;

  while (i < len) {
    const ch = lower.charCodeAt(i);
    if (
      ch === 108 &&
      lower.startsWith("level", i) &&
      (i === 0 || !isAsciiAlphaNum(lower.charCodeAt(i - 1))) &&
      i + 5 < len &&
      isAsciiSpace(lower.charCodeAt(i + 5))
    ) {
      let j = i + 5;
      while (j < len && isAsciiSpace(lower.charCodeAt(j))) j += 1;
      const dStart = j;
      while (j < len && isAsciiDigit(lower.charCodeAt(j))) j += 1;
      if (j > dStart) {
        acc.level = Math.max(acc.level, Number.parseInt(lower.slice(dStart, j), 10));
      }
      i = j;
      continue;
    }

    if (isAsciiDigit(ch)) {
      const dStart = i;
      while (i < len && isAsciiDigit(lower.charCodeAt(i))) i += 1;
      const num = Number.parseInt(lower.slice(dStart, i), 10);
      let j = i;
      while (j < len && isAsciiSpace(lower.charCodeAt(j))) j += 1;
      if (j < len && lower.charCodeAt(j) === 40 && cachedCloseIdx !== -1) {
        if (cachedCloseIdx <= j) {
          cachedCloseIdx = lower.indexOf(")", j + 1);
          if (cachedCloseIdx >= 0) {
            let after = cachedCloseIdx + 1;
            while (after < len && isAsciiSpace(lower.charCodeAt(after))) after += 1;
            cachedAfterCloseIdx = after;
          }
        }
        if (cachedCloseIdx >= 0) {
          j = cachedAfterCloseIdx;
        }
      }
      if (j + 3 <= len) {
        const token = lower.slice(j, j + 3);
        const boundaryOk = j + 3 === len || !isAsciiAlphaNum(lower.charCodeAt(j + 3));
        if (boundaryOk && (token === "str" || token === "dex" || token === "int")) {
          if (token === "str") acc.str = Math.max(acc.str, num);
          else if (token === "dex") acc.dex = Math.max(acc.dex, num);
          else acc.int = Math.max(acc.int, num);
          i = j + 3;
        }
      }
      continue;
    }

    i += 1;
  }
}

export function hasGrantsSkillInRaw(rawText: string): boolean {
  for (const rawLine of rawText.split("\n")) {
    const lower = rawLine.trim().toLowerCase();
    if (lower.includes("grants skill:")) return true;
    if (lower.startsWith("grants level ") && lower.includes(" skill:")) return true;
  }
  return false;
}

export function parseItemTextRequirements(rawText: string): ParsedItemRequirements {
  const acc = { level: 0, str: 0, dex: 0, int: 0 };
  let inReqBlock = false;

  for (const rawLine of rawText.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("----")) {
      inReqBlock = false;
      continue;
    }
    const lower = line.toLowerCase();
    if (lower === "requirements:") {
      inReqBlock = true;
      continue;
    }
    if (lower.startsWith("levelreq:")) {
      acc.level = Math.max(acc.level, parseLeadingUint(line.slice("levelreq:".length)));
    } else if (lower.startsWith("requires level:")) {
      acc.level = Math.max(acc.level, parseLeadingUint(line.slice("requires level:".length)));
    }
    const reqTail = extractRequiresTail(line);
    if (reqTail !== null) {
      scanRequiresTailLinear(reqTail, acc);
      continue;
    }
    if (inReqBlock) {
      if (lower.startsWith("level:")) {
        acc.level = Math.max(acc.level, parseLeadingUint(line.slice("level:".length)));
      } else if (lower.startsWith("str:") || lower.startsWith("strength:")) {
        const colon = line.indexOf(":");
        acc.str = Math.max(acc.str, parseLeadingUint(line.slice(colon + 1)));
      } else if (lower.startsWith("dex:") || lower.startsWith("dexterity:")) {
        const colon = line.indexOf(":");
        acc.dex = Math.max(acc.dex, parseLeadingUint(line.slice(colon + 1)));
      } else if (lower.startsWith("int:") || lower.startsWith("intelligence:")) {
        const colon = line.indexOf(":");
        acc.int = Math.max(acc.int, parseLeadingUint(line.slice(colon + 1)));
      }
    }
  }
  return acc;
}

function lookupBaseHandKind(
  baseLower: string,
  isMagic: boolean,
  baseMap: ReadonlyMap<string, WeaponHandKind>,
): WeaponHandKind | undefined {
  const direct = baseMap.get(baseLower);
  if (direct !== undefined) return direct;
  const parenIdx = baseLower.indexOf(" (");
  if (parenIdx > 0) {
    const trimmed = baseMap.get(baseLower.slice(0, parenIdx).trim());
    if (trimmed !== undefined) return trimmed;
  }
  if (isMagic) {
    const words = baseLower.split(/\s+/).filter((w) => w.length > 0);
    const maxLen = Math.min(words.length, 5);
    for (let span = maxLen; span >= 1; span -= 1) {
      for (let start = 0; start + span <= words.length; start += 1) {
        const cand = baseMap.get(words.slice(start, start + span).join(" "));
        if (cand !== undefined) return cand;
      }
    }
  }
  return undefined;
}

export function classifyWeaponHandKind(
  rawText: string,
  baseName: string,
  options?: CompareSlotPlanOptions,
): WeaponHandKind {
  let itemClass = "";
  let isMagic = false;
  for (const rawLine of rawText.split("\n")) {
    const line = rawLine.trim();
    const low = line.toLowerCase();
    if (low.startsWith("item class:")) {
      itemClass = line.slice("item class:".length).trim();
    } else if (low === "rarity: magic") {
      isMagic = true;
    }
  }
  if (itemClass.length > 0) {
    if (TWO_HAND_CLASS_RE.test(itemClass)) return "2h";
    if (BOW_CLASS_RE.test(itemClass)) return "bow";
    if (OFFHAND_CLASS_RE.test(itemClass)) return "offhand";
    if (ONE_HAND_CLASS_RE.test(itemClass)) return "1h";
  }
  const baseLower = baseName.trim().toLowerCase();
  if (baseLower.length === 0) return "empty";
  const resolved = lookupBaseHandKind(baseLower, isMagic, getBaseHandKindMap(options));
  return resolved ?? "unknown";
}

export function parseItemHeader(rawText: string): {
  readonly name: string;
  readonly baseName: string;
} {
  const headers: string[] = [];
  for (const rawLine of rawText.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || /^(?:Rarity|Item Class):/i.test(line)) continue;
    if (ITEM_META_LINE_RE.test(line)) break;
    headers.push(line);
    if (headers.length >= 2) break;
  }
  if (headers.length === 0) return { name: "Unknown Item", baseName: "" };
  if (headers.length === 1) {
    const only = decodeXmlEntities(headers[0] ?? "");
    return { name: only, baseName: only };
  }
  const title = decodeXmlEntities(headers[0] ?? "");
  const base = decodeXmlEntities(headers[1] ?? "");
  return { name: `${title}, ${base}`, baseName: base };
}
