// SPDX-License-Identifier: GPL-3.0-only
import { escapeRegExp, foldHan, hasCjk, ownValue, stripRichLinks } from "@pob4agents/core";
/**
 * Unified Trilingual (EN / TW / CN) PoE2 `ItemDocument` & Ctrl+C clipboard parser.
 * Supports equipment, jewels, flasks, charms, waystones, tablets, relics,
 * WeGame/CN spaced headers (`稀 有 度:`, `物 品 类 别:`), and multi-item clipboard splitting.
 * Pure isomorphic module (0 node:* imports).
 */

import { classifyItemCategory } from "../catalog/base_catalog.js";
import type { CraftDataStore } from "../catalog/data_store.js";

import type { AffixSide, CraftRealm, ItemCategory, ItemRarity, ModDomain } from "../types.js";

const RANGE_OR_NUM_RE =
  /\((?<lo>[+-]?\d+(?:\.\d+)?)\s*-\s*(?<hi>[+-]?\d+(?:\.\d+)?)\)|(?<num>[+-]?\d+(?:\.\d+)?)/g;
const CTRL_ALT_HEADER_RE = /\{\s*(Prefix|Suffix)\s+Modifier\s+"([^"]+)"\s+\(Tier:\s*(\d+)\)/i;
const POB_META_TAG_RE = /\{(?:mutated|unscalable|custom|range:[^}]+|tags:[^}]+|variant:[^}]+)\}/gi;
const STAT_LINE_RE =
  /^(?:\{|\[?[+-]?\d|adds\s+|gain\s+|grants\s+|leech\s+|used\s+when\s+|has\s+\d|socketed\s+|trigger\s+|bears\s+the\s+mark|allocates\s+|cannot\s+|can\s+|enemies\s+|minions\s+|companions\s+|attacks\s+|spells\s+|projectiles\s+|your\s+|you\s+|skills\s+|recover\s+|possessed\s+by\s+|energy\s+shield\s+|map\s+|area\s+|bosses\s+|when\s+|fountains\s+|also\s+grants\s+)/i;
const POE1_ILLEGAL_LINE_RE =
  /prefixes cannot be changed|suffixes cannot be changed|can have up to 3 crafted modifiers|cannot roll attack modifiers|cannot roll caster modifiers|前缀无法被改变|后缀无法被改变|最多可以有\s*3\s*个工艺词缀/i;
const ITEM_START_HEADER_RE =
  /^\s*(?:Item\s+Class\s*:|物\s*品\s*(?:类\s*别|類\s*別|种\s*类|種\s*類)\s*[:：]|Rarity\s*:|稀\s*有\s*度\s*[:：])/i;
const USES_REMAINING_RE =
  /^(?:uses\s*remaining|剩余使用次数|剩餘使用次數|使用剩余次数|使用剩餘次數)\s*[:：]\s*(\d+)/i;

const ZH_RARITY_MAP: Readonly<Record<string, ItemRarity>> = {
  普通: "NORMAL",
  魔法: "MAGIC",
  稀有: "RARE",
  传奇: "UNIQUE",
  傳奇: "UNIQUE",
  暗金: "UNIQUE",
  normal: "NORMAL",
  magic: "MAGIC",
  rare: "RARE",
  unique: "UNIQUE",
};

const CATALYST_ZH_MAP: Readonly<Record<string, string>> = {
  火焰: "fire",
  冰霜: "cold",
  闪电: "lightning",
  閃電: "lightning",
  混沌: "chaos",
  物理: "physical",
  生命: "life",
  魔力: "mana",
  防御: "defences",
  防禦: "defences",
  攻击: "attack",
  攻擊: "attack",
  施法: "caster",
  属性: "attribute",
  屬性: "attribute",
  速度: "speed",
};

const IGNORED_META_KEYS: ReadonlySet<string> = new Set(
  [
    "itemclass 物品类别 物品類別 物品种类 物品種類 sockets 插槽 插槽数 levelreq level str dex int",
    "armour evasion evasionrating energyshield ward spirit uniqueid rune charmslots requirements",
    "requires catalyst catalystquality limitedto radius blockchance block 格挡几率 格擋機率",
    "physicaldamage elementaldamage chaosdamage criticalhitchance attackspersecond weaponrange",
    "reloadtime trapthrowingtime duration charges uses usesremaining 物理伤害 元素伤害 混沌伤害",
    "护甲 闪避值 能量护盾 需求 等级 需求等级 需求等級 暴击几率 暴击率 暴擊機率 暴擊率",
    "每秒攻击次数 武器范围 精魂 装填时间 裝填時間 投掷时间 投擲時間 剩余使用次数 剩餘使用次數",
  ]
    .join(" ")
    .split(" "),
);

const EQUIPMENT_ITEM_CLASS_RE =
  /\b(?:swords?|daggers?|traps?|claws?|axes?|maces?|sceptres?|spears?|flails?|bows?|staves|staff|quarterstaves|quarterstaff|crossbows?|wands?|talismans?|quivers?|foci|focus|shields?|targes?|bucklers?|helmets?|body\s+armours?|gloves?|boots?|rings?|amulets?|belts?)\b|塔盾|纹章盾|紋章盾|圆盾|圓盾|轻盾|輕盾|盾牌|单手剑|單手劍|双手剑|雙手劍|剑|劍|匕首|陷阱|詭雷|法杖|长杖|長杖|细杖|細杖|节杖|節杖|权杖|權杖|弓|弩|战弩|戰弩|长矛|長矛|战矛|戰矛|锤|錘|斧|爪|箭袋|法器|聚能器|魔符|胸甲|头盔|頭盔|手套|护手|護手|鞋子|战靴|戰靴|戒指|项链|項鍊|护身符|護身符|腰带|腰帶/i;

export interface ParsedModLine {
  readonly rawLine: string;
  readonly sideHint: AffixSide | null;
  readonly nameHint: string | null;
  readonly tierHint: number | null;
}

export interface ItemDocument {
  readonly rawText: string;
  readonly realmHint: CraftRealm;
  readonly itemClass: string | null;
  readonly itemCategory: ItemCategory;
  readonly rarity: ItemRarity;
  readonly itemName: string;
  readonly baseRaw: string;
  readonly headerNames: readonly string[];
  readonly ilvl: number;
  readonly quality: number;
  readonly catalystTag: string | null;
  readonly usesRemaining: number | null;
  readonly corrupted: boolean;
  readonly sanctified: boolean;
  readonly mirrored: boolean;
  readonly unidentified: boolean;
  readonly implicits: readonly string[];
  readonly rawModLines: readonly ParsedModLine[];
  readonly legalityIssues: readonly string[];
}

export function cleanRichMarkup(text: string): string {
  return stripRichLinks(text);
}

export function extractValues(text: string): number[] {
  const vals: number[] = [];
  RANGE_OR_NUM_RE.lastIndex = 0;
  let m = RANGE_OR_NUM_RE.exec(text);
  while (m !== null) {
    const numStr = m.groups?.num;
    if (numStr !== undefined) {
      vals.push(Math.abs(Number(numStr)));
    }
    m = RANGE_OR_NUM_RE.exec(text);
  }
  return vals;
}

const BOUNDS_CACHE = new Map<string, readonly (readonly [number, number])[]>();

export function extractBounds(statText: string): readonly (readonly [number, number])[] {
  const cached = BOUNDS_CACHE.get(statText);
  if (cached !== undefined) {
    return cached;
  }
  const bounds: Array<readonly [number, number]> = [];
  RANGE_OR_NUM_RE.lastIndex = 0;
  let m = RANGE_OR_NUM_RE.exec(statText);
  while (m !== null) {
    const loStr = m.groups?.lo;
    const hiStr = m.groups?.hi;
    const numStr = m.groups?.num;
    if (loStr !== undefined && hiStr !== undefined) {
      const a = Math.abs(Number(loStr));
      const b = Math.abs(Number(hiStr));
      bounds.push([Math.min(a, b), Math.max(a, b)]);
    } else if (numStr !== undefined) {
      const v = Math.abs(Number(numStr));
      bounds.push([v, v]);
    }
    m = RANGE_OR_NUM_RE.exec(statText);
  }
  if (BOUNDS_CACHE.size < 4096) {
    BOUNDS_CACHE.set(statText, bounds);
  }
  return bounds;
}

function stripTagCaseInsensitive(
  text: string,
  tag: string,
): { readonly text: string; readonly matched: boolean } {
  const re = new RegExp(escapeRegExp(tag), "gi");
  if (!re.test(text)) {
    return { text, matched: false };
  }
  return { text: text.replace(re, "").trim(), matched: true };
}

export interface StrippedDomainMod {
  readonly cleanedText: string;
  readonly domain: ModDomain;
  readonly fractured: boolean;
  readonly isCrafted: boolean;
  readonly isDesecrated: boolean;
}

export function detectDomainAndStrip(rawLine: string): StrippedDomainMod {
  let s = cleanRichMarkup(rawLine).trim();
  let fractured = false;
  let isCrafted = false;
  let isDesecrated = false;
  let domain: ModDomain = "explicit";

  for (const tag of ["{fractured}", "(fractured)", "(破裂)", "（破裂）", "(分裂)", "（分裂）"]) {
    const r = stripTagCaseInsensitive(s, tag);
    if (r.matched) {
      fractured = true;
      s = r.text;
    }
  }
  for (const tag of ["{crafted}", "(crafted)", "(工艺)", "（工艺）", "(工藝)", "（工藝）"]) {
    const r = stripTagCaseInsensitive(s, tag);
    if (r.matched) {
      isCrafted = true;
      s = r.text;
    }
  }
  for (const tag of [
    "{desecrated}",
    "(desecrated)",
    "(亵渎)",
    "（亵渎）",
    "(褻瀆)",
    "（褻瀆）",
    "(渎灵)",
    "（渎灵）",
    "(瀆靈)",
    "（瀆靈）",
  ]) {
    const r = stripTagCaseInsensitive(s, tag);
    if (r.matched) {
      isDesecrated = true;
      domain = "desecrated";
      s = r.text;
    }
  }

  const domainTags: ReadonlyArray<readonly [string, ModDomain]> = [
    ["{implicit}", "implicit"],
    ["(implicit)", "implicit"],
    ["(基底)", "implicit"],
    ["(固定词缀)", "implicit"],
    ["(固定詞綴)", "implicit"],
    ["{enchant}", "enchant"],
    ["(enchant)", "enchant"],
    ["(附魔)", "enchant"],
    ["{rune}", "rune"],
    ["(rune)", "rune"],
    ["(符文)", "rune"],
  ];
  for (const [tag, dom] of domainTags) {
    const r = stripTagCaseInsensitive(s, tag);
    if (r.matched) {
      domain = dom;
      s = r.text;
    }
  }

  if (fractured && domain === "explicit") {
    domain = "fractured";
  } else if (isCrafted && domain === "explicit") {
    domain = "crafted";
  }
  s = s.replace(POB_META_TAG_RE, "").trim();
  const low = s.toLowerCase();
  if (
    low.startsWith("grants skill:") ||
    low.startsWith("给予技能:") ||
    low.startsWith("給予技能:")
  ) {
    domain = "implicit";
  }
  return { cleanedText: s, domain, fractured, isCrafted, isDesecrated };
}

export function parseCatalystTag(keyRaw: string): string | null {
  const m = /[（(]([^）)]+)[）)]/.exec(keyRaw);
  if (m === null) {
    return null;
  }
  const inner = (m[1] ?? "").trim().toLowerCase();
  for (const [zh, en] of Object.entries(CATALYST_ZH_MAP)) {
    if (inner.includes(zh)) {
      return en;
    }
  }
  const word = inner.replace("modifiers", "").replace("词缀", "").replace("詞綴", "").trim();
  const first = word.split(/\s+/)[0];
  return first !== undefined && first.length > 0 ? first : null;
}

export function looksLikeStatLine(cleanLn: string): boolean {
  return STAT_LINE_RE.test(cleanLn) || /[\d%]/.test(cleanLn);
}

const CN_REALM_MARKERS: readonly string[] = [
  "石板",
  "物品类别",
  "物品种类",
  "物品等级",
  "引路石",
  "该装备",
  "此装备",
  "此物品的",
  "地图",
  "词缀",
] as const;

function detectRealmHint(rawText: string): CraftRealm {
  if (!hasCjk(rawText)) {
    return "intl";
  }
  if (foldHan(rawText) !== rawText) {
    return "tw";
  }
  const compact = rawText.replace(/\s+/g, "");
  for (const marker of CN_REALM_MARKERS) {
    if (compact.includes(marker)) {
      return "cn";
    }
  }
  if (rawText.includes("碑牌")) {
    return "tw";
  }
  return "cn";
}

/**
 * Split multi-item clipboard payloads cleanly without breaking internal `--------` sections.
 * Recognizes new item boundaries at `Item Class:` / `物 品 类 别:` / `Rarity:` / `稀 有 度:`
 * once we have already seen content from a previous item.
 */
export function splitClipboardItems(rawText: string): string[] {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return [];
  }
  const lines = trimmed.split(/\r?\n/);
  const chunks: string[][] = [];
  let current: string[] = [];
  let currentHasSeparatorOrMod = false;
  let currentHasRarity = false;

  for (const line of lines) {
    const clean = line.trim();
    const isItemClass =
      /^(?:Item\s+Class\s*:|物\s*品\s*(?:类\s*别|類\s*別|种\s*类|種\s*類)\s*[:：])/i.test(clean);
    const isRarity = /^(?:Rarity\s*:|稀\s*有\s*度\s*[:：])/i.test(clean);

    const startsNewItem =
      current.length > 0 &&
      ((isItemClass && (currentHasRarity || currentHasSeparatorOrMod)) ||
        (isRarity && currentHasRarity));

    if (startsNewItem) {
      const joined = current.join("\n").trim();
      if (joined.length > 0) {
        chunks.push(current);
      }
      current = [line];
      currentHasSeparatorOrMod = false;
      currentHasRarity = isRarity;
      continue;
    }

    current.push(line);
    if (isRarity) {
      currentHasRarity = true;
    } else if (/^-{4,}\s*$/.test(clean)) {
      currentHasSeparatorOrMod = true;
    } else if (clean.length > 0 && !ITEM_START_HEADER_RE.test(clean)) {
      currentHasSeparatorOrMod = true;
    }
  }

  if (current.length > 0) {
    const joined = current.join("\n").trim();
    if (joined.length > 0) {
      chunks.push(current);
    }
  }
  return chunks.map((c) => c.join("\n").trim()).filter((c) => c.length > 0);
}

interface MutableHeaderMeta {
  rarity: ItemRarity;
  itemClass: string | null;
  ilvl: number;
  quality: number;
  catalystTag: string | null;
  inPobImplicits: number;
  inHeader: boolean;
}

function tryConsumeMetaLine(
  cleanLn: string,
  meta: MutableHeaderMeta,
  ilvlOverride: number | undefined,
): boolean {
  if (!cleanLn.includes(":") && !cleanLn.includes("：")) {
    return false;
  }
  const normColon = cleanLn.replace("：", ":");
  const colonIdx = normColon.indexOf(":");
  const kRaw = normColon.slice(0, colonIdx);
  const vStr = normColon.slice(colonIdx + 1).trim();
  const kComp = kRaw.replace(/\s+/g, "").toLowerCase();

  if (kComp === "rarity" || kComp === "稀有度") {
    const vCompact = vStr.replace(/\s+/g, "");
    meta.rarity =
      ownValue(ZH_RARITY_MAP, vCompact.toLowerCase()) ??
      ownValue(ZH_RARITY_MAP, vCompact) ??
      "RARE";
    return true;
  }
  if (
    kComp === "itemclass" ||
    kComp === "物品类别" ||
    kComp === "物品類別" ||
    kComp === "物品种类" ||
    kComp === "物品種類"
  ) {
    meta.itemClass = vStr;
    return true;
  }
  if (kComp === "itemlevel" || kComp === "物品等级" || kComp === "物品等級") {
    meta.inHeader = false;
    const nm = /\d+/.exec(vStr);
    if (nm !== null && ilvlOverride === undefined) {
      meta.ilvl = Number(nm[0]);
    }
    return true;
  }
  if (kComp.startsWith("quality") || kComp.startsWith("品质") || kComp.startsWith("品質")) {
    meta.inHeader = false;
    const nm = /\d+/.exec(vStr);
    if (nm !== null) {
      meta.quality = Number(nm[0]);
    }
    const cat = parseCatalystTag(kRaw);
    if (cat !== null) {
      meta.catalystTag = cat;
    }
    return true;
  }
  if (kComp === "implicits") {
    meta.inHeader = false;
    const nm = /\d+/.exec(vStr);
    meta.inPobImplicits = nm !== null ? Number(nm[0]) : 0;
    return true;
  }
  if (IGNORED_META_KEYS.has(kComp)) {
    meta.inHeader = false;
    return true;
  }
  return false;
}

export function parseItemDocument(
  rawText: string,
  store?: CraftDataStore,
  ilvlOverride?: number,
): ItemDocument {
  const meta: MutableHeaderMeta = {
    rarity: "RARE",
    itemClass: null,
    ilvl: ilvlOverride ?? 82,
    quality: 0,
    catalystTag: null,
    inPobImplicits: 0,
    inHeader: true,
  };
  let usesRemaining: number | null = null;
  let corrupted = false;
  let sanctified = false;
  let mirrored = false;
  let unidentified = false;
  const headerNames: string[] = [];
  const implicits: string[] = [];
  const rawModLines: ParsedModLine[] = [];
  const legalityIssues: string[] = [];

  const sections = rawText
    .trim()
    .split(/^-{4,}\s*$/m)
    .map((sec) =>
      sec
        .split(/\r?\n/)
        .map((ln) => ln.trim())
        .filter((ln) => ln.length > 0),
    )
    .filter((sec) => sec.length > 0);

  let pendingSide: AffixSide | null = null;
  let pendingName: string | null = null;
  let pendingTier: number | null = null;

  for (let secIdx = 0; secIdx < sections.length; secIdx += 1) {
    const sec = sections[secIdx];
    if (sec === undefined) continue;
    if (secIdx > 0) meta.inHeader = false;

    for (const ln of sec) {
      const cleanLn = cleanRichMarkup(ln).trim();
      const low = cleanLn.toLowerCase();

      const hm = CTRL_ALT_HEADER_RE.exec(cleanLn);
      if (hm !== null) {
        meta.inHeader = false;
        pendingSide = (hm[1] ?? "").toLowerCase() === "prefix" ? "prefix" : "suffix";
        pendingName = hm[2] ?? null;
        pendingTier = Number(hm[3]);
        continue;
      }
      if (POE1_ILLEGAL_LINE_RE.test(cleanLn)) {
        meta.inHeader = false;
        legalityIssues.push(`检测到 PoE1 工艺台元词缀（PoE2 不存在）: ${cleanLn}`);
        continue;
      }
      if (low === "corrupted" || low === "已腐化" || low === "已污染" || low === "已汙染") {
        meta.inHeader = false;
        corrupted = true;
        continue;
      }
      if (low === "sanctified" || low === "已神圣化" || low === "已聖化") {
        meta.inHeader = false;
        sanctified = true;
        continue;
      }
      if (low === "mirrored" || low === "已复制" || low === "已複製") {
        meta.inHeader = false;
        mirrored = true;
        continue;
      }
      if (low === "unidentified" || low === "未鉴定" || low === "未鑑定") {
        meta.inHeader = false;
        unidentified = true;
        continue;
      }
      const usesMatch = USES_REMAINING_RE.exec(cleanLn);
      if (usesMatch !== null) {
        meta.inHeader = false;
        usesRemaining = Number(usesMatch[1]);
        continue;
      }
      if (tryConsumeMetaLine(cleanLn, meta, ilvlOverride)) {
        continue;
      }

      if (meta.inHeader && secIdx === 0 && meta.inPobImplicits === 0) {
        if (cleanLn.startsWith("{") || cleanLn.startsWith("+") || cleanLn.startsWith("-")) {
          meta.inHeader = false;
        } else if (headerNames.length > 0 && looksLikeStatLine(cleanLn)) {
          meta.inHeader = false;
        } else {
          headerNames.push(cleanLn);
          const maxHdr = meta.rarity === "NORMAL" ? 1 : 2;
          if (headerNames.length >= maxHdr) {
            meta.inHeader = false;
          } else if (meta.rarity === "MAGIC" && headerNames.length === 1 && store !== undefined) {
            if (store.l10n.lookupExactBase(cleanLn) !== null) {
              meta.inHeader = false;
            }
          }
          continue;
        }
      }

      if (meta.inPobImplicits > 0) {
        meta.inPobImplicits -= 1;
        implicits.push(cleanLn);
        continue;
      }

      rawModLines.push({
        rawLine: cleanLn,
        sideHint: pendingSide,
        nameHint: pendingName,
        tierHint: pendingTier,
      });
      pendingSide = null;
      pendingName = null;
      pendingTier = null;
    }
  }

  const itemName = headerNames[0] ?? "";
  const baseRaw = headerNames.length >= 2 ? (headerNames[1] ?? "") : (headerNames[0] ?? "");
  const realmHint = detectRealmHint(rawText);
  const baseCategory = classifyItemCategory("", meta.itemClass ?? undefined);
  const itemCategory: ItemCategory =
    baseCategory !== "unknown"
      ? baseCategory
      : meta.itemClass !== null && EQUIPMENT_ITEM_CLASS_RE.test(meta.itemClass)
        ? "equipment"
        : "unknown";

  return {
    rawText,
    realmHint,
    itemClass: meta.itemClass,
    itemCategory,
    rarity: meta.rarity,
    itemName,
    baseRaw,
    headerNames,
    ilvl: meta.ilvl,
    quality: meta.quality,
    catalystTag: meta.catalystTag,
    usesRemaining,
    corrupted,
    sanctified,
    mirrored,
    unidentified,
    implicits,
    rawModLines,
    legalityIssues,
  };
}

export function parseItemDocuments(
  rawText: string,
  store?: CraftDataStore,
  ilvlOverride?: number,
): ItemDocument[] {
  return splitClipboardItems(rawText).map((chunk) => parseItemDocument(chunk, store, ilvlOverride));
}
