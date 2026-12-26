// SPDX-License-Identifier: GPL-3.0-only
import {
  echoText,
  isRecord,
  isUnknownArray,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import { compactAsciiAlnum, trimTrailingColons } from "./fallback_matchers.js";
import { cleanWeGameText, normWeGameKey, parseLeadingInt } from "./text_normalize.js";

export const AMBIGUOUS_CN_BASE_TAG = "[AMBIGUOUS-CN-BASE]" as const;

export interface WeGameBaseItemProfile {
  readonly reqLevel: number;
  readonly reqStr: number;
  readonly reqDex: number;
  readonly reqInt: number;
  readonly armour?: number | undefined;
  readonly evasion?: number | undefined;
  readonly energyShield?: number | undefined;
  readonly critChance?: number | undefined;
  readonly attackRate?: number | undefined;
  readonly hasImplicit?: boolean | undefined;
  readonly implicitKeywords?: readonly string[] | undefined;
}

/**
 * Verified PoB2 `v0.28.1` `Data/Bases/*.lua` profiles for every known PoE2 1.0 colliding
 * simplified-CN base pair so offline WeGame imports disambiguate deterministically without
 * guessing by traversal order. Engine `Data/Bases/*.lua` profiles override/extend this map.
 */
const BUNDLED_COLLIDING_BASE_PROFILES: ReadonlyMap<string, WeGameBaseItemProfile> = new Map([
  ["Embellished Gloves", { reqLevel: 51, reqStr: 0, reqDex: 0, reqInt: 64, energyShield: 37 }],
  ["Adorned Gloves", { reqLevel: 61, reqStr: 0, reqDex: 0, reqInt: 76, energyShield: 43 }],
  ["Hermit Garb", { reqLevel: 0, reqStr: 0, reqDex: 0, reqInt: 0, evasion: 16, energyShield: 16 }],
  [
    "Anchorite Garb",
    { reqLevel: 33, reqStr: 0, reqDex: 31, reqInt: 31, evasion: 132, energyShield: 46 },
  ],
  [
    "Sturdy Crossbow",
    { reqLevel: 10, reqStr: 13, reqDex: 13, reqInt: 0, critChance: 5, attackRate: 1.45 },
  ],
  [
    "Robust Crossbow",
    { reqLevel: 48, reqStr: 48, reqDex: 48, reqInt: 0, critChance: 5, attackRate: 1.45 },
  ],
  ["Antler Focus", { reqLevel: 10, reqStr: 0, reqDex: 0, reqInt: 17, energyShield: 18 }],
  ["Staghorn Focus", { reqLevel: 48, reqStr: 0, reqDex: 0, reqInt: 69, energyShield: 45 }],
  ["Ancient Mitts", { reqLevel: 54, reqStr: 67, reqDex: 0, reqInt: 0, armour: 137 }],
  [
    "Ancient Gauntlets",
    { reqLevel: 70, reqStr: 52, reqDex: 52, reqInt: 0, armour: 89, evasion: 81 },
  ],
  [
    "Brigand Mace",
    {
      reqLevel: 33,
      reqStr: 60,
      reqDex: 0,
      reqInt: 0,
      critChance: 5,
      attackRate: 1.4,
      hasImplicit: true,
      implicitKeywords: ["armour", "护甲", "破甲"],
    },
  ],
  [
    "Bandit Mace",
    {
      reqLevel: 59,
      reqStr: 104,
      reqDex: 0,
      reqInt: 0,
      critChance: 5,
      attackRate: 1.4,
      hasImplicit: false,
    },
  ],
  ["Warpick", { reqLevel: 22, reqStr: 41, reqDex: 0, reqInt: 0, critChance: 7, attackRate: 1.4 }],
  [
    "Battle Pick",
    { reqLevel: 51, reqStr: 91, reqDex: 0, reqInt: 0, critChance: 7, attackRate: 1.4 },
  ],
  [
    "Crackling Quarterstaff",
    { reqLevel: 16, reqStr: 0, reqDex: 25, reqInt: 12, critChance: 10, attackRate: 1.35 },
  ],
  [
    "Bolting Quarterstaff",
    { reqLevel: 78, reqStr: 0, reqDex: 127, reqInt: 50, critChance: 10, attackRate: 1.35 },
  ],
  [
    "Roaring Talisman",
    {
      reqLevel: 54,
      reqStr: 62,
      reqDex: 0,
      reqInt: 44,
      critChance: 8,
      attackRate: 1.2,
      hasImplicit: true,
      implicitKeywords: ["warcries", "rage", "战吼", "怒火", "盛怒"],
    },
  ],
  [
    "Howling Talisman",
    {
      reqLevel: 55,
      reqStr: 63,
      reqDex: 0,
      reqInt: 45,
      critChance: 9,
      attackRate: 1.25,
      hasImplicit: true,
      implicitKeywords: ["block", "格挡", "格擋"],
    },
  ],
  [
    "Frenzied Talisman",
    {
      reqLevel: 22,
      reqStr: 28,
      reqDex: 0,
      reqInt: 20,
      critChance: 8,
      attackRate: 1.3,
      hasImplicit: false,
    },
  ],
  [
    "Fury Talisman",
    {
      reqLevel: 59,
      reqStr: 67,
      reqDex: 0,
      reqInt: 48,
      critChance: 8,
      attackRate: 1.2,
      hasImplicit: true,
      implicitKeywords: ["maximum rage", "盛怒上限", "怒火上限"],
    },
  ],
]);

const ITEM_BASE_HEADER_RE = /itemBases\["([^"]+)"\]\s*=\s*\{/g;
const LUA_REQ_BLOCK_RE = /\breq\s*=\s*\{([^}]*)\}/;
const LUA_ARMOUR_BLOCK_RE = /\barmour\s*=\s*\{([^}]*)\}/;
const LUA_WEAPON_BLOCK_RE = /\bweapon\s*=\s*\{([^}]*)\}/;
const LUA_IMPLICIT_RE = /\bimplicit\s*=\s*"([^"]*)"/;

function parseLuaFieldNum(block: string | undefined, key: string): number | undefined {
  if (block === undefined) {
    return undefined;
  }
  const m = new RegExp(`\\b${key}\\s*=\\s*(\\d+(?:\\.\\d+)?)`).exec(block);
  if (m?.[1] === undefined) {
    return undefined;
  }
  const v = Number(m[1]);
  return Number.isFinite(v) ? v : undefined;
}

/**
 * Parse PoB2 `Data/Bases/*.lua` files into numeric base profiles (`req`, `armour`, `weapon`,
 * `implicit`) for deterministic CN homonym base disambiguation.
 */
export function parseBaseItemProfilesFromLuaTexts(
  luaTexts: readonly string[],
): ReadonlyMap<string, WeGameBaseItemProfile> {
  const out = new Map<string, WeGameBaseItemProfile>();
  for (const text of luaTexts) {
    ITEM_BASE_HEADER_RE.lastIndex = 0;
    const starts: Array<{ readonly name: string; readonly idx: number }> = [];
    while (true) {
      const m = ITEM_BASE_HEADER_RE.exec(text);
      if (m === null) break;
      const name = m[1];
      if (name !== undefined && name.length > 0) {
        starts.push({ name, idx: m.index });
      }
    }
    for (let i = 0; i < starts.length; i += 1) {
      const cur = starts[i];
      if (cur === undefined) continue;
      const nextIdx = starts[i + 1]?.idx ?? text.length;
      const slice = text.slice(cur.idx, nextIdx);
      const reqBlock = LUA_REQ_BLOCK_RE.exec(slice)?.[1];
      const armourBlock = LUA_ARMOUR_BLOCK_RE.exec(slice)?.[1];
      const weaponBlock = LUA_WEAPON_BLOCK_RE.exec(slice)?.[1];
      const implicitStr = LUA_IMPLICIT_RE.exec(slice)?.[1];

      const armour = parseLuaFieldNum(armourBlock, "Armour");
      const evasion = parseLuaFieldNum(armourBlock, "Evasion");
      const energyShield = parseLuaFieldNum(armourBlock, "EnergyShield");
      const critChance = parseLuaFieldNum(weaponBlock, "CritChanceBase");
      const attackRate = parseLuaFieldNum(weaponBlock, "AttackRateBase");

      out.set(cur.name, {
        reqLevel: parseLuaFieldNum(reqBlock, "level") ?? 0,
        reqStr: parseLuaFieldNum(reqBlock, "str") ?? 0,
        reqDex: parseLuaFieldNum(reqBlock, "dex") ?? 0,
        reqInt: parseLuaFieldNum(reqBlock, "int") ?? 0,
        ...(armour !== undefined ? { armour } : {}),
        ...(evasion !== undefined ? { evasion } : {}),
        ...(energyShield !== undefined ? { energyShield } : {}),
        ...(critChance !== undefined ? { critChance } : {}),
        ...(attackRate !== undefined ? { attackRate } : {}),
        hasImplicit: implicitStr !== undefined && implicitStr.trim().length > 0,
      });
    }
  }
  return out;
}

function lookupBaseProfile(
  enName: string,
  engineProfiles?: ReadonlyMap<string, WeGameBaseItemProfile> | undefined,
): WeGameBaseItemProfile | undefined {
  const direct = engineProfiles?.get(enName) ?? BUNDLED_COLLIDING_BASE_PROFILES.get(enName);
  if (direct !== undefined) {
    return direct;
  }
  for (const prefix of ["Runeforged ", "Runemastered "]) {
    if (enName.startsWith(prefix)) {
      const inner = enName.slice(prefix.length);
      const innerHit = engineProfiles?.get(inner) ?? BUNDLED_COLLIDING_BASE_PROFILES.get(inner);
      if (innerHit !== undefined) {
        return innerHit;
      }
    }
  }
  return undefined;
}

function firstNestedVal(raw: unknown): string {
  if (!isUnknownArray(raw) || raw.length === 0) return "";
  const first = raw[0];
  if (!isUnknownArray(first) || first.length === 0) return "";
  const v = first[0];
  return typeof v === "string" || typeof v === "number" ? String(v) : "";
}

function parseLeadingFloat(raw: string): number | null {
  const m = /[+-]?\d+(?:\.\d+)?/.exec(raw);
  if (m?.[0] === undefined) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

interface RawItemSignals {
  readonly isUnique: boolean;
  readonly iconCompact: string;
  readonly reqLevel: number | null;
  readonly reqStr: number | null;
  readonly reqDex: number | null;
  readonly reqInt: number | null;
  readonly quality: number;
  readonly armour: number | null;
  readonly evasion: number | null;
  readonly energyShield: number | null;
  readonly critChance: number | null;
  readonly attackRate: number | null;
  readonly hasReqMod: boolean;
  readonly hasLocalArmourMod: boolean;
  readonly hasLocalEvasionMod: boolean;
  readonly hasLocalEsMod: boolean;
  readonly hasNegativeDefMod: boolean;
  readonly hasLocalCritOrSpeedMod: boolean;
  readonly implicitTextsLower: readonly string[];
}

function collectModStrings(item: Readonly<Record<string, unknown>>): string[] {
  const out: string[] = [];
  for (const field of [
    "implicitMods",
    "explicitMods",
    "craftedMods",
    "fracturedMods",
    "enchantMods",
    "runeMods",
    "desecratedMods",
  ]) {
    const arr = item[field];
    if (!isUnknownArray(arr)) continue;
    for (const entry of arr) {
      if (typeof entry === "string") {
        out.push(cleanWeGameText(entry));
      } else if (isRecord(entry)) {
        const s = readOptionalString(entry, "desc") ?? readOptionalString(entry, "text");
        if (s !== undefined) out.push(cleanWeGameText(s));
      }
    }
  }
  return out;
}

function extractRawItemSignals(item: Readonly<Record<string, unknown>>): RawItemSignals {
  const frameType = readOptionalNumber(item, "frameType") ?? 2;
  const isUnique = frameType === 3 || frameType === 9 || frameType === 10 || frameType === 14;
  const iconRaw = readOptionalString(item, "icon") ?? "";
  const iconCompact = compactAsciiAlnum(iconRaw);

  let reqLevel: number | null = null;
  let reqStr: number | null = null;
  let reqDex: number | null = null;
  let reqInt: number | null = null;
  if (isUnknownArray(item.requirements)) {
    for (const req of item.requirements) {
      if (!isRecord(req)) continue;
      const name = trimTrailingColons(
        normWeGameKey(cleanWeGameText(readOptionalString(req, "name") ?? "")),
      )
        .trim()
        .toLowerCase();
      const num = parseLeadingInt(firstNestedVal(req.values));
      if (num === null) continue;
      if (name === "level" || name === "等级") reqLevel = num;
      else if (name === "str" || name === "strength" || name === "力量") reqStr = num;
      else if (name === "dex" || name === "dexterity" || name === "敏捷") reqDex = num;
      else if (name === "int" || name === "intelligence" || name === "智慧" || name === "智力") {
        reqInt = num;
      }
    }
  }

  let quality = 0;
  let armour: number | null = null;
  let evasion: number | null = null;
  let energyShield: number | null = null;
  let critChance: number | null = null;
  let attackRate: number | null = null;
  if (isUnknownArray(item.properties)) {
    for (const prop of item.properties) {
      if (!isRecord(prop)) continue;
      const ptype = readOptionalNumber(prop, "type");
      const name = trimTrailingColons(
        normWeGameKey(cleanWeGameText(readOptionalString(prop, "name") ?? "")),
      )
        .trim()
        .toLowerCase();
      const val = cleanWeGameText(firstNestedVal(prop.values));
      if (val.length === 0) continue;
      if (ptype === 6 || name === "quality" || name === "品质") {
        quality = parseLeadingInt(val) ?? quality;
      } else if (ptype === 16 || name === "armour" || name === "护甲") {
        armour = parseLeadingInt(val);
      } else if (
        ptype === 17 ||
        name === "evasion" ||
        name === "evasion rating" ||
        name === "闪避" ||
        name === "闪避值"
      ) {
        evasion = parseLeadingInt(val);
      } else if (ptype === 18 || name === "energy shield" || name === "能量护盾") {
        energyShield = parseLeadingInt(val);
      } else if (
        ptype === 12 ||
        name === "critical hit chance" ||
        name === "攻击暴击率" ||
        name === "暴击率"
      ) {
        critChance = parseLeadingFloat(val);
      } else if (ptype === 13 || name === "attacks per second" || name === "每秒攻击次数") {
        attackRate = parseLeadingFloat(val);
      }
    }
  }

  const allMods = collectModStrings(item).map((m) => normWeGameKey(m).toLowerCase());
  const hasReqMod = allMods.some(
    (m) =>
      m.includes("requirement") ||
      m.includes("需求降低") ||
      m.includes("需求提高") ||
      m.includes("属性需求"),
  );
  const hasLocalArmourMod = allMods.some((m) => m.includes("armour") || m.includes("护甲"));
  const hasLocalEvasionMod = allMods.some((m) => m.includes("evasion") || m.includes("闪避"));
  const hasLocalEsMod = allMods.some((m) => m.includes("energy shield") || m.includes("能量护盾"));
  const hasNegativeDefMod = allMods.some(
    (m) =>
      (m.includes("reduced") || m.includes("less") || m.includes("降低") || m.includes("减少")) &&
      (m.includes("armour") ||
        m.includes("evasion") ||
        m.includes("energy shield") ||
        m.includes("护甲") ||
        m.includes("闪避") ||
        m.includes("能量护盾")),
  );
  const hasLocalCritOrSpeedMod = allMods.some(
    (m) =>
      m.includes("critical") ||
      m.includes("attack speed") ||
      m.includes("暴击") ||
      m.includes("攻击速度"),
  );
  const implicitRaw = isUnknownArray(item.implicitMods) ? item.implicitMods : [];
  const implicitTextsLower = implicitRaw
    .map((entry) => {
      if (typeof entry === "string") return normWeGameKey(cleanWeGameText(entry)).toLowerCase();
      if (isRecord(entry)) {
        const s = readOptionalString(entry, "desc") ?? readOptionalString(entry, "text") ?? "";
        return normWeGameKey(cleanWeGameText(s)).toLowerCase();
      }
      return "";
    })
    .filter((s) => s.length > 0);

  return {
    isUnique,
    iconCompact,
    reqLevel,
    reqStr,
    reqDex,
    reqInt,
    quality,
    armour,
    evasion,
    energyShield,
    critChance,
    attackRate,
    hasReqMod,
    hasLocalArmourMod,
    hasLocalEvasionMod,
    hasLocalEsMod,
    hasNegativeDefMod,
    hasLocalCritOrSpeedMod,
    implicitTextsLower,
  };
}

function matchesUnmoddedDefence(observed: number, base: number, quality: number): boolean {
  if (observed === base) {
    return true;
  }
  if (quality > 0) {
    const scaledFloor = Math.floor(base * (1 + quality / 100));
    const scaledRound = Math.round(base * (1 + quality / 100));
    if (observed === scaledFloor || observed === scaledRound) {
      return true;
    }
  }
  return false;
}

export interface CnBaseDisambiguationResult {
  readonly chosen: string;
  readonly ambiguous: boolean;
  readonly candidates: readonly string[];
  readonly warning: string | null;
}

/**
 * Deterministically disambiguate a Chinese base name that maps to multiple PoE2 EN bases
 * using reliable raw WeGame item signals (icon/EN id, attribute/level requirements, base
 * defenses, weapon stats, or innate implicits). Never guesses silently: when signals cannot
 * narrow to a unique EN base, emits an explicit `[AMBIGUOUS-CN-BASE]` warning listing all
 * plausible candidates.
 */
export function disambiguateCnBaseCandidates(
  rawBase: string,
  rawCandidates: readonly string[],
  item: Readonly<Record<string, unknown>>,
  engineProfiles?: ReadonlyMap<string, WeGameBaseItemProfile> | undefined,
): CnBaseDisambiguationResult {
  const uniqueSorted = [...new Set(rawCandidates)].sort();
  if (uniqueSorted.length <= 1) {
    return {
      chosen: uniqueSorted[0] ?? rawBase,
      ambiguous: false,
      candidates: uniqueSorted,
      warning: null,
    };
  }

  const sig = extractRawItemSignals(item);

  // Signal 1: explicit EN base identifier or icon URL asset slug.
  const enBaseHint = readOptionalString(item, "enBaseType")?.trim();
  if (enBaseHint !== undefined && enBaseHint.length > 0) {
    const exactEn = uniqueSorted.find((c) => c.toLowerCase() === enBaseHint.toLowerCase());
    if (exactEn !== undefined) {
      return { chosen: exactEn, ambiguous: false, candidates: uniqueSorted, warning: null };
    }
  }
  if (sig.iconCompact.length > 0) {
    const iconMatches = uniqueSorted.filter((c) => sig.iconCompact.includes(compactAsciiAlnum(c)));
    if (iconMatches.length === 1 && iconMatches[0] !== undefined) {
      return { chosen: iconMatches[0], ambiguous: false, candidates: uniqueSorted, warning: null };
    }
  }

  let pool = uniqueSorted;
  const narrow = (pred: (enName: string, p: WeGameBaseItemProfile) => boolean): void => {
    const pairs = pool.map((en) => [en, lookupBaseProfile(en, engineProfiles)] as const);
    if (pairs.some(([, p]) => p === undefined)) {
      return;
    }
    const next = pairs
      .filter(
        (pair): pair is readonly [string, WeGameBaseItemProfile] =>
          pair[1] !== undefined && pred(pair[0], pair[1]),
      )
      .map(([en]) => en);
    if (next.length > 0 && next.length < pool.length) {
      pool = next;
    }
  };

  // Signal 2: exact base Str/Dex/Int requirements (non-unique items without requirement mods).
  if (!sig.isUnique && !sig.hasReqMod) {
    if (sig.reqStr !== null || sig.reqDex !== null || sig.reqInt !== null) {
      narrow(
        (_, p) =>
          (sig.reqStr === null || p.reqStr === sig.reqStr) &&
          (sig.reqDex === null || p.reqDex === sig.reqDex) &&
          (sig.reqInt === null || p.reqInt === sig.reqInt),
      );
    }
  }

  // Signal 3: level requirement lower-bound elimination (itemReqLevel < base.reqLevel is impossible).
  if (pool.length > 1 && sig.reqLevel !== null && !sig.hasReqMod) {
    const lvl = sig.reqLevel;
    narrow((_, p) => p.reqLevel <= lvl);
  }

  // Signal 4: base defence type presence, lower-bound elimination, and unmodded exact match.
  if (pool.length > 1 && !sig.isUnique && !sig.hasNegativeDefMod) {
    if (sig.armour !== null || sig.evasion !== null || sig.energyShield !== null) {
      // Presence/absence on unmodified defense types (e.g. Ancient Mitts vs Ancient Gauntlets).
      if (sig.evasion !== null && !sig.hasLocalEvasionMod) {
        narrow((_, p) => (p.evasion ?? 0) > 0);
      } else if (sig.evasion === null) {
        narrow((_, p) => (p.evasion ?? 0) === 0);
      }
      if (sig.armour !== null && !sig.hasLocalArmourMod) {
        narrow((_, p) => (p.armour ?? 0) > 0);
      } else if (sig.armour === null) {
        narrow((_, p) => (p.armour ?? 0) === 0);
      }
      if (sig.energyShield !== null && !sig.hasLocalEsMod) {
        narrow((_, p) => (p.energyShield ?? 0) > 0);
      } else if (sig.energyShield === null) {
        narrow((_, p) => (p.energyShield ?? 0) === 0);
      }

      // Lower-bound elimination (item defence cannot be below base defence without negative mods).
      if (pool.length > 1 && sig.armour !== null) {
        const obs = sig.armour;
        narrow((_, p) => (p.armour ?? 0) <= obs);
      }
      if (pool.length > 1 && sig.evasion !== null) {
        const obs = sig.evasion;
        narrow((_, p) => (p.evasion ?? 0) <= obs);
      }
      if (pool.length > 1 && sig.energyShield !== null) {
        const obs = sig.energyShield;
        narrow((_, p) => (p.energyShield ?? 0) <= obs);
      }

      // Exact unmodded defence match when no local defence modifiers are present.
      if (pool.length > 1 && sig.armour !== null && !sig.hasLocalArmourMod) {
        const obs = sig.armour;
        narrow(
          (_, p) => p.armour !== undefined && matchesUnmoddedDefence(obs, p.armour, sig.quality),
        );
      }
      if (pool.length > 1 && sig.evasion !== null && !sig.hasLocalEvasionMod) {
        const obs = sig.evasion;
        narrow(
          (_, p) => p.evasion !== undefined && matchesUnmoddedDefence(obs, p.evasion, sig.quality),
        );
      }
      if (pool.length > 1 && sig.energyShield !== null && !sig.hasLocalEsMod) {
        const obs = sig.energyShield;
        narrow(
          (_, p) =>
            p.energyShield !== undefined &&
            matchesUnmoddedDefence(obs, p.energyShield, sig.quality),
        );
      }
    }
  }

  // Signal 5: weapon base crit/APS (unmodded) and innate implicit keywords.
  if (pool.length > 1 && !sig.hasLocalCritOrSpeedMod) {
    if (sig.critChance !== null) {
      const crit = sig.critChance;
      narrow((_, p) => p.critChance !== undefined && Math.abs(p.critChance - crit) < 0.05);
    }
    if (pool.length > 1 && sig.attackRate !== null) {
      const aps = sig.attackRate;
      narrow((_, p) => p.attackRate !== undefined && Math.abs(p.attackRate - aps) < 0.02);
    }
  }
  if (pool.length > 1 && sig.implicitTextsLower.length > 0) {
    narrow(
      (_, p) =>
        p.implicitKeywords?.some((kw) => sig.implicitTextsLower.some((ln) => ln.includes(kw))) ===
        true,
    );
  }

  if (pool.length === 1 && pool[0] !== undefined) {
    return { chosen: pool[0], ambiguous: false, candidates: uniqueSorted, warning: null };
  }

  const chosen = pool[0] ?? uniqueSorted[0] ?? rawBase;
  const warning = `${AMBIGUOUS_CN_BASE_TAG} Ambiguous Chinese base '${echoText(rawBase)}' could be [${pool.join(" | ")}] (defaulted to '${chosen}'); verify base defenses/requirements in PoB2.`;
  return {
    chosen,
    ambiguous: true,
    candidates: pool,
    warning,
  };
}
