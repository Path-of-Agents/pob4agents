// SPDX-License-Identifier: GPL-3.0-only
/**
 * Trilingual (EN / zh-CN / zh-TW) PoE2 1.0 clipboard metadata, Waystone header keys,
 * `Grants Skill` extraction, `— Unscalable Value` stripping, `Ctrl+Alt+C` advanced
 * modifier headers, inline `(lo-hi)` numeric ranges, and flavor-text filtering.
 * Pure isomorphic module (0 node:* imports).
 */

import { foldHan, hasCjk } from "@pob4agents/core";
import type { AffixSide, CraftRealm, ItemCategory, ItemRarity } from "../types.js";

export interface InlineNumericRange {
  readonly min: number;
  readonly max: number;
  readonly current?: number;
}

export interface InlineRangeExtractResult {
  readonly cleanText: string;
  readonly inlineRanges: readonly InlineNumericRange[];
}

export interface GrantedSkillMeta {
  readonly rawLine: string;
  readonly skillName: string;
  readonly level: number | null;
  readonly maxLevel: number | null;
}

export interface CtrlAltModHeader {
  readonly side: AffixSide;
  readonly name: string | null;
  readonly tier: number | null;
}

export interface MutableHeaderMeta {
  rarity: ItemRarity;
  itemClass: string | null;
  ilvl: number;
  quality: number;
  catalystTag: string | null;
  waystoneTier: number | null;
  revivesAvailable: number | null;
  inPobImplicits: number;
  inHeader: boolean;
  inFlavorText: boolean;
  readonly flavorText: string[];
}

export const ZH_RARITY_MAP: ReadonlyMap<string, ItemRarity> = new Map([
  ["普通", "NORMAL"],
  ["魔法", "MAGIC"],
  ["稀有", "RARE"],
  ["传奇", "UNIQUE"],
  ["傳奇", "UNIQUE"],
  ["暗金", "UNIQUE"],
  ["normal", "NORMAL"],
  ["magic", "MAGIC"],
  ["rare", "RARE"],
  ["unique", "UNIQUE"],
]);

const CATALYST_ZH_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["火焰", "fire"],
  ["冰霜", "cold"],
  ["闪电", "lightning"],
  ["閃電", "lightning"],
  ["混沌", "chaos"],
  ["物理", "physical"],
  ["生命", "life"],
  ["魔力", "mana"],
  ["防御", "defences"],
  ["防禦", "defences"],
  ["攻击", "attack"],
  ["攻擊", "attack"],
  ["施法", "caster"],
  ["属性", "attribute"],
  ["屬性", "attribute"],
  ["速度", "speed"],
];

const WAYSTONE_TIER_KEYS: ReadonlySet<string> = new Set([
  "waystonetier",
  "maptier",
  "换界石阶级",
  "換界石階級",
  "引路石阶级",
  "引路石階級",
  "换界石等阶",
  "引路石等阶",
  "地图阶级",
  "地圖階級",
]);

const REVIVES_KEYS: ReadonlySet<string> = new Set([
  "revivesavailable",
  "revivalsavailable",
  "剩余复活次数",
  "剩餘復活次數",
  "可用复活次数",
  "可用復活次數",
  "复活次数",
  "復活次數",
  "复活限制",
  "可用的復活",
]);

const FLAVOR_HEADER_KEYS: ReadonlySet<string> = new Set([
  "flavourtext",
  "flavortext",
  "风味文本",
  "風味文本",
  "背景故事",
]);

const IGNORED_META_KEYS: ReadonlySet<string> = new Set(
  [
    "itemclass 物品类别 物品類別 物品种类 物品種類 sockets 插槽 插槽数 levelreq level str dex int",
    "armour evasion evasionrating energyshield ward runicward spirit uniqueid rune charmslots requirements",
    "requires catalyst catalystquality limitedto radius blockchance chancetoblock block 格挡几率 格擋機率",
    "physicaldamage elementaldamage chaosdamage criticalhitchance attackspersecond weaponrange",
    "reloadtime trapthrowingtime duration charges uses usesremaining 物理伤害 元素伤害 混沌伤害",
    "护甲 闪避值 能量护盾 符文结界 符文結界 需求 等级 需求等级 需求等級 暴击几率 暴击率 暴擊機率 暴擊率",
    "每秒攻击次数 武器范围 精魂 装填时间 裝填時間 投掷时间 投擲時間 剩余使用次数 剩餘使用次數",
    "waystonedropchance monsterpacksize magicmonsters raremonsters itemrarity itemquantity goldfound",
    "experiencegain arealevel monsterlevel delirious waystonerarity mapboss instability note 备注 備註",
    "引路石掉落几率 换界石掉落几率 引路石掉落概率 换界石掉落概率 換界石掉落機率 換界石掉落幾率 引路石掉落機率",
    "怪物群大小 怪物群规模 怪物群規模 魔法怪物 稀有怪物 物品稀有度 物品数量 物品數量",
    "金币掉落 金幣掉落 经验获取 經驗獲取 区域等级 區域等級 怪物等级 怪物等級 惊悸迷雾 譫妄",
    "换界石稀有度 引路石稀有度 換界石稀有度",
  ]
    .join(" ")
    .split(" "),
);

export const CN_REALM_MARKERS: readonly string[] = [
  "石板",
  "物品类别",
  "物品种类",
  "物品等级",
  "引路石",
  "换界石",
  "该装备",
  "此装备",
  "此物品的",
  "地图",
  "词缀",
] as const;

export function parseCatalystTag(keyRaw: string): string | null {
  const m = /[（(]([^）)]+)[）)]/.exec(keyRaw);
  if (m === null) {
    return null;
  }
  const inner = (m[1] ?? "").trim().toLowerCase();
  for (const [zh, en] of CATALYST_ZH_PAIRS) {
    if (inner.includes(zh)) {
      return en;
    }
  }
  const word = inner.replace("modifiers", "").replace("词缀", "").replace("詞綴", "").trim();
  const first = word.split(/\s+/)[0];
  return first !== undefined && first.length > 0 ? first : null;
}

export function tryConsumeMetaLine(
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
      ZH_RARITY_MAP.get(vCompact.toLowerCase()) ?? ZH_RARITY_MAP.get(vCompact) ?? "RARE";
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
  if (WAYSTONE_TIER_KEYS.has(kComp)) {
    meta.inHeader = false;
    const nm = /\d+/.exec(vStr);
    if (nm !== null) {
      meta.waystoneTier = Number(nm[0]);
    }
    return true;
  }
  if (REVIVES_KEYS.has(kComp)) {
    meta.inHeader = false;
    const nm = /\d+/.exec(vStr);
    if (nm !== null) {
      meta.revivesAvailable = Number(nm[0]);
    }
    return true;
  }
  if (FLAVOR_HEADER_KEYS.has(kComp)) {
    meta.inHeader = false;
    meta.inFlavorText = true;
    if (vStr.length > 0) {
      meta.flavorText.push(vStr);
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

const UNSCALABLE_DASH_RE =
  /\s*(?:—|–|--|-)\s*(?:unscalable\s+value|unscalable|不可缩放(?:的?数值|的值)?|无法缩放(?:的?数值|的值)?|不可縮放(?:的?數值|的值)?|無法縮放(?:的?數值|的值)?)(?![A-Za-z0-9_])/gi;
const UNSCALABLE_TAG_RE =
  /\s*(?:\{unscalable\}|[（(]\s*(?:unscalable(?:\s+value)?|不可缩放(?:的?数值|的值)?|无法缩放(?:的?数值|的值)?|不可縮放(?:的?數值|的值)?|無法縮放(?:的?數值|的值)?)\s*[）)])/gi;

export function stripUnscalableMarker(text: string): {
  readonly text: string;
  readonly unscalable: boolean;
} {
  let unscalable = false;
  let out = text.replace(UNSCALABLE_DASH_RE, () => {
    unscalable = true;
    return "";
  });
  out = out.replace(UNSCALABLE_TAG_RE, () => {
    unscalable = true;
    return "";
  });
  return {
    text: unscalable ? out.replace(/\s{2,}/g, " ").trim() : text,
    unscalable,
  };
}

const GRANTS_SKILL_PREFIX_RE =
  /^(?:\{[^}]+\}\s*)*(?:grants\s+skill|赋予技能|賦予技能|给予技能|給予技能)\s*[:：]\s*(.+)$/i;
const MAX_LEVEL_SUFFIX_RE =
  /\s*[（(]\s*(?:max\s+level|最大等级|最高等级|等级上限|最大等級|最高等級|等級上限)\s*[:：]?\s*(\d+)\s*[）)]\s*$/i;
const TRAILING_TAG_STRIP_RE =
  /\s*[（(]\s*(?:implicit|augmented|基底|固定词缀|固定詞綴)\s*[）)]\s*$/gi;
const LEVEL_LEADING_RE = /^(?:level|等级|等級)\s*(\d+)\s+(.+)$/i;
const LEVEL_ZH_SUFFIX_RE = /^(\d+)\s*[级級]\s*(.+)$/;

export function parseGrantedSkillLine(rawLine: string): GrantedSkillMeta | null {
  const stripped = stripUnscalableMarker(rawLine.trim()).text;
  const m = GRANTS_SKILL_PREFIX_RE.exec(stripped);
  if (m === null) {
    return null;
  }
  let body = (m[1] ?? "").trim();
  let maxLevel: number | null = null;
  let changed = true;
  while (changed) {
    changed = false;
    const maxM = MAX_LEVEL_SUFFIX_RE.exec(body);
    if (maxM !== null) {
      maxLevel = Number(maxM[1]);
      body = body.slice(0, maxM.index).trim();
      changed = true;
      continue;
    }
    const nextBody = body.replace(TRAILING_TAG_STRIP_RE, "").trim();
    if (nextBody !== body) {
      body = nextBody;
      changed = true;
    }
  }

  let level: number | null = null;
  const leadLvl = LEVEL_LEADING_RE.exec(body);
  if (leadLvl !== null) {
    level = Number(leadLvl[1]);
    body = (leadLvl[2] ?? "").trim();
  } else {
    const zhLvl = LEVEL_ZH_SUFFIX_RE.exec(body);
    if (zhLvl !== null) {
      level = Number(zhLvl[1]);
      body = (zhLvl[2] ?? "").trim();
    }
  }
  if (body.length === 0) {
    return null;
  }
  return { rawLine: rawLine.trim(), skillName: body, level, maxLevel };
}

const CTRL_ALT_KEYWORD_RE =
  /\b(?:prefix|suffix|implicit|enchant|rune|augment|unique|crafted|desecrated|modifier|mastery)\b|前缀|前綴|后缀|後綴|字首|字尾|词缀|詞綴|基底|固定|附魔|符文|传奇|傳奇|工艺|工藝|渎灵|瀆靈/i;
const CTRL_ALT_NAME_RE = /(?:"([^"]+)"|“([^”]+)”|「([^」]+)」|『([^』]+)』)/;
const CTRL_ALT_TIER_RE =
  /[（(]\s*(?:tier|t|阶数|阶级|等阶|阶|階級|等階|階)\s*[:：]?\s*(\d+)\s*[）)]/i;

export function parseCtrlAltModHeader(cleanLn: string): CtrlAltModHeader | null {
  if (!cleanLn.startsWith("{") || !cleanLn.endsWith("}")) {
    return null;
  }
  const inner = cleanLn.slice(1, -1).trim();
  if (inner.length === 0 || !CTRL_ALT_KEYWORD_RE.test(inner)) {
    return null;
  }
  const head = inner.split(/[—–]/)[0] ?? inner;
  let side: AffixSide = "none";
  if (/\bprefix\b|前缀|前綴|字首/i.test(head)) {
    side = "prefix";
  } else if (/\bsuffix\b|后缀|後綴|字尾/i.test(head)) {
    side = "suffix";
  } else if (/\bimplicit\b|基底|固定/i.test(head)) {
    side = "implicit";
  } else if (/\benchant\b|附魔/i.test(head)) {
    side = "enchant";
  } else if (/\b(?:rune|augment)\b|符文|镶嵌|鑲嵌/i.test(head)) {
    side = "rune";
  }
  const nm = CTRL_ALT_NAME_RE.exec(inner);
  const name = nm !== null ? (nm[1] ?? nm[2] ?? nm[3] ?? nm[4] ?? null) : null;
  const tm = CTRL_ALT_TIER_RE.exec(inner);
  const tier = tm !== null ? Number(tm[1]) : null;
  return { side, name, tier };
}

const INLINE_RANGE_RE =
  /(?<outerSign>(?<![\d.])[+-])?(?:(?<cur>\d+(?:\.\d+)?)[ \t]*)?[（(]\s*(?<lo>[+-]?\d+(?:\.\d+)?)\s*[-–—~]\s*(?<hi>[+-]?\d+(?:\.\d+)?)\s*[）)]/g;

export function extractInlineRanges(text: string): InlineRangeExtractResult {
  const inlineRanges: InlineNumericRange[] = [];
  let hasRolledCurrent = false;
  INLINE_RANGE_RE.lastIndex = 0;

  const cleanText = text.replace(INLINE_RANGE_RE, (full, ...args: unknown[]) => {
    const groups = args[args.length - 1];
    if (typeof groups !== "object" || groups === null) {
      return full;
    }
    const outerSign = Reflect.get(groups, "outerSign");
    const curRaw = Reflect.get(groups, "cur");
    const loRaw = Reflect.get(groups, "lo");
    const hiRaw = Reflect.get(groups, "hi");
    if (typeof loRaw !== "string" || typeof hiRaw !== "string") {
      return full;
    }
    const signStr = typeof outerSign === "string" ? outerSign : "";
    const hasOuterNeg = signStr === "-";
    const distributeOuterNeg = hasOuterNeg && !loRaw.startsWith("-") && !loRaw.startsWith("+");
    const a = distributeOuterNeg ? -Number(loRaw) : Number(loRaw);
    const b = distributeOuterNeg ? -Number(hiRaw) : Number(hiRaw);
    const min = Math.min(a, b);
    const max = Math.max(a, b);

    if (typeof curRaw === "string" && curRaw.length > 0) {
      hasRolledCurrent = true;
      const curNum = hasOuterNeg ? -Number(curRaw) : Number(curRaw);
      inlineRanges.push({ min, max, current: curNum });
      return `${signStr}${curRaw}`;
    }
    inlineRanges.push({ min, max });
    return full;
  });

  return {
    cleanText: hasRolledCurrent ? cleanText.replace(/\s{2,}/g, " ").trim() : text,
    inlineRanges,
  };
}

const USAGE_NOTE_RE =
  /^(?:can\s+be\s+used\s+in\s+a\s+map\s+device|waystones?\s+can\s+only\s+be\s+used\s+once|place\s+into\s+an\s+(?:empty|allocated)\b|right\s+click\s+(?:this|to)\b|shift\s+click\s+to\b|可在地图装置中使用|可在地圖裝置中使用|引路石只能使用一次|换界石只能使用一次|換界石只能使用一次|放入空的.*插槽|右键点击|點擊右鍵|按住\s*shift)/i;

export function isUsageNoteLine(cleanLn: string): boolean {
  return USAGE_NOTE_RE.test(cleanLn);
}

const MOD_DOMAIN_TAG_RE =
  /[（({](?:implicit|crafted|fractured|desecrated|enchant|rune|corrupted|mutated|基底|固定词缀|固定詞綴|工艺|工藝|分裂|破裂|渎灵|瀆靈|亵渎|褻瀆|附魔|符文)[）)}]/i;
const QUOTED_FLAVOR_RE = /^(?:["“「『].*["”」』]?|(?:—{1,2}|--)\s*\S.*|-\s+(?!\d)\S.*)$/;
const MECH_STAT_KEYWORD_RE =
  /\b(?:cannot|always|never|ignore|instead|immune|unblockable|unlucky|triggers?|allocates?|socketed|grants?|skills?|damag(?:e|ing)|resistance|critical|maximum|life|mana|energy\s+shield|armour|evasion|spirit|flask|charm|curse|ailment|bleed|poison|ignite|freeze|shock|stun|charge|minion|totem|trap|hits?|kill|blocks?|dodge|leech|regenerat\w*|aura|projectile|attack|spell|chaos|fire|cold|lightning|physical|elemental)\b|无法|無法|免疫|无视|無視|暴击|暴擊|伤害|傷害|抗性|生命|魔力|能量护盾|能量護盾|护甲|護甲|闪避|閃避|精魂|技能|药剂|藥劑|诅咒|詛咒|异常|異常|流血|中毒|点燃|點燃|冰冻|冰凍|感电|感電|击中|擊中|击杀|擊殺|格挡|格擋|偷取|回复|回復|召唤物|召喚物|光环|光環|触发|觸發|投射物|攻击|攻擊|法术|法術/i;
const FLAVOR_PUNCT_RE = /[.!?。！？…—,;，；"“”「」『』]/;

export function isFlavorTextSection(
  lines: readonly string[],
  rarity: ItemRarity,
  itemCategory: ItemCategory,
  seenExplicitSection: boolean,
): boolean {
  if (!seenExplicitSection || lines.length === 0) {
    return false;
  }
  if (rarity !== "UNIQUE" && itemCategory !== "waystone") {
    return false;
  }
  if (lines.some((ln) => MOD_DOMAIN_TAG_RE.test(ln) || /[\d%]|^[+-]\d/.test(ln))) {
    return false;
  }
  const allQuoted = lines.every((ln) => QUOTED_FLAVOR_RE.test(ln));
  if (allQuoted) {
    return true;
  }
  for (const ln of lines) {
    if (
      parseCtrlAltModHeader(ln) !== null ||
      parseGrantedSkillLine(ln) !== null ||
      MECH_STAT_KEYWORD_RE.test(ln)
    ) {
      return false;
    }
  }
  return lines.length >= 2 || lines.some((ln) => FLAVOR_PUNCT_RE.test(ln));
}

export function isWaystoneClassOrBase(itemClass: string | null, baseRaw: string): boolean {
  const combined = `${itemClass ?? ""} ${baseRaw}`.toLowerCase();
  return (
    combined.includes("waystone") ||
    combined.includes("换界石") ||
    combined.includes("換界石") ||
    combined.includes("引路石")
  );
}

const RANGE_OR_NUM_RE =
  /\((?<lo>[+-]?\d+(?:\.\d+)?)\s*-\s*(?<hi>[+-]?\d+(?:\.\d+)?)\)|(?<num>[+-]?\d+(?:\.\d+)?)/g;
const STAT_LINE_RE =
  /^(?:\{|\[?[+-]?\d|adds\s+|gain\s+|grants\s+|获得\s*|赋予\s*|賦予\s*|leech\s+|used\s+when\s+|has\s+\d|socketed\s+|trigger\s+|bears\s+the\s+mark|allocates\s+|cannot\s+|can\s+|enemies\s+|minions\s+|companions\s+|attacks\s+|spells\s+|projectiles\s+|your\s+|you\s+|skills\s+|recover\s+|possessed\s+by\s+|energy\s+shield\s+|map\s+|area\s+|bosses\s+|when\s+|fountains\s+|also\s+grants\s+)/i;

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

export function looksLikeStatLine(cleanLn: string): boolean {
  return STAT_LINE_RE.test(cleanLn) || /[\d%]/.test(cleanLn);
}

export function detectRealmHint(rawText: string): CraftRealm {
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
