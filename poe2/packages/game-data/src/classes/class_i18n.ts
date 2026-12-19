// SPDX-License-Identifier: GPL-3.0-only
import { foldHan } from "@pob4agents/core";

export interface Poe2ClassI18nEntry {
  readonly kind: "class" | "ascendancy";
  readonly en: string;
  readonly cn: string;
  readonly tw: string;
  readonly className: string;
  readonly aliases: readonly string[];
}

/**
 * Complete PoE2 1.0 Class (10) & Ascendancy (27) tri-realm i18n dictionary (EN / ZH-CN / ZH-TW).
 * 0.5.5 (8 classes / 23 ascendancies) verified against PoB2 `Data/poe2/zh-rCN` & `zh-rTW`
 * (`passives.json` / `ui.json`); 1.0 additions (Duelist / Shadow + 4 ascendancies) grounded in
 * official EN 1.0 Patch Notes plus official CN/TW preview names and common aliases.
 */
export const POE2_CLASSES_AND_ASCENDANCIES_I18N: readonly Poe2ClassI18nEntry[] = [
  // 10 Base Classes
  { kind: "class", en: "Witch", cn: "女巫", tw: "女巫", className: "Witch", aliases: [] },
  { kind: "class", en: "Ranger", cn: "游侠", tw: "遊俠", className: "Ranger", aliases: [] },
  { kind: "class", en: "Warrior", cn: "战士", tw: "戰士", className: "Warrior", aliases: [] },
  {
    kind: "class",
    en: "Sorceress",
    cn: "术士",
    tw: "女術者",
    className: "Sorceress",
    aliases: ["女术士", "魔巫"],
  },
  {
    kind: "class",
    en: "Huntress",
    cn: "猎手",
    tw: "女獵人",
    className: "Huntress",
    aliases: ["女猎手", "女猎人"],
  },
  {
    kind: "class",
    en: "Mercenary",
    cn: "佣兵",
    tw: "傭兵",
    className: "Mercenary",
    aliases: ["雇佣兵"],
  },
  { kind: "class", en: "Monk", cn: "武僧", tw: "僧侶", className: "Monk", aliases: [] },
  { kind: "class", en: "Druid", cn: "德鲁伊", tw: "德魯伊", className: "Druid", aliases: [] },
  {
    kind: "class",
    en: "Duelist",
    cn: "决斗者",
    tw: "決鬥者",
    className: "Duelist",
    aliases: ["The Duelist", "决斗"],
  },
  {
    kind: "class",
    en: "Shadow",
    cn: "暗影",
    tw: "暗影",
    className: "Shadow",
    aliases: ["The Shadow", "暗影刺客"],
  },

  // Witch Ascendancies
  {
    kind: "ascendancy",
    en: "Infernalist",
    cn: "驱炎使",
    tw: "獄火師",
    className: "Witch",
    aliases: ["狱火师", "狱术师", "炼狱师", "地狱师"],
  },
  {
    kind: "ascendancy",
    en: "Blood Mage",
    cn: "命源法师",
    tw: "血法師",
    className: "Witch",
    aliases: ["血法师"],
  },
  { kind: "ascendancy", en: "Lich", cn: "巫妖", tw: "巫妖", className: "Witch", aliases: [] },
  {
    kind: "ascendancy",
    en: "Abyssal Lich",
    cn: "深渊巫妖",
    tw: "深淵妖巫",
    className: "Witch",
    aliases: [],
  },

  // Ranger Ascendancies
  { kind: "ascendancy", en: "Deadeye", cn: "锐眼", tw: "銳眼", className: "Ranger", aliases: [] },
  {
    kind: "ascendancy",
    en: "Pathfinder",
    cn: "追猎者",
    tw: "追獵者",
    className: "Ranger",
    aliases: [],
  },

  // Warrior Ascendancies
  { kind: "ascendancy", en: "Titan", cn: "泰坦", tw: "泰坦", className: "Warrior", aliases: [] },
  {
    kind: "ascendancy",
    en: "Warbringer",
    cn: "战争使者",
    tw: "戰爭使者",
    className: "Warrior",
    aliases: [],
  },
  {
    kind: "ascendancy",
    en: "Smith of Kitava",
    cn: "奇塔弗匠师",
    tw: "奇塔弗工匠",
    className: "Warrior",
    aliases: ["奇塔弗铁匠", "奇塔弗的铁匠"],
  },

  // Sorceress Ascendancies
  {
    kind: "ascendancy",
    en: "Stormweaver",
    cn: "风暴编织者",
    tw: "風暴編織者",
    className: "Sorceress",
    aliases: [],
  },
  {
    kind: "ascendancy",
    en: "Chronomancer",
    cn: "塑时术师",
    tw: "時空幻術師",
    className: "Sorceress",
    aliases: ["时空术士", "时光术士"],
  },
  {
    kind: "ascendancy",
    en: "Disciple of Varashta",
    cn: "瓦拉煞的门徒",
    tw: "瓦拉什塔門徒",
    className: "Sorceress",
    aliases: ["瓦拉什塔信徒", "瓦拉什塔的信徒"],
  },

  // Huntress Ascendancies
  {
    kind: "ascendancy",
    en: "Amazon",
    cn: "亚马逊",
    tw: "亞馬遜",
    className: "Huntress",
    aliases: [],
  },
  {
    kind: "ascendancy",
    en: "Spirit Walker",
    cn: "灵魂行者",
    tw: "靈魂行者",
    className: "Huntress",
    aliases: ["灵行者"],
  },
  {
    kind: "ascendancy",
    en: "Ritualist",
    cn: "仪祭师",
    tw: "儀式行者",
    className: "Huntress",
    aliases: ["仪式师"],
  },

  // Mercenary Ascendancies
  {
    kind: "ascendancy",
    en: "Tactician",
    cn: "战术家",
    tw: "智勇軍師",
    className: "Mercenary",
    aliases: [],
  },
  {
    kind: "ascendancy",
    en: "Witchhunter",
    cn: "猎巫人",
    tw: "女巫獵人",
    className: "Mercenary",
    aliases: [],
  },
  {
    kind: "ascendancy",
    en: "Gemling Legionnaire",
    cn: "古灵使徒",
    tw: "古靈軍團",
    className: "Mercenary",
    aliases: ["宝石军团", "宝石军团士兵"],
  },

  // Monk Ascendancies
  {
    kind: "ascendancy",
    en: "Martial Artist",
    cn: "武圣",
    tw: "武聖",
    className: "Monk",
    aliases: ["武道家"],
  },
  {
    kind: "ascendancy",
    en: "Invoker",
    cn: "祈求者",
    tw: "祈靈者",
    className: "Monk",
    aliases: [],
  },
  {
    kind: "ascendancy",
    en: "Acolyte of Chayula",
    cn: "夏乌拉追随者",
    tw: "夏烏拉侍僧",
    className: "Monk",
    aliases: ["夏乌拉侍僧", "夏乌拉的侍僧"],
  },

  // Druid Ascendancies
  {
    kind: "ascendancy",
    en: "Oracle",
    cn: "神谕者",
    tw: "先知",
    className: "Druid",
    aliases: ["先知"],
  },
  { kind: "ascendancy", en: "Shaman", cn: "萨满", tw: "薩滿", className: "Druid", aliases: [] },

  // Duelist Ascendancies (PoE2 1.0)
  {
    kind: "ascendancy",
    en: "Knight",
    cn: "骑士",
    tw: "騎士",
    className: "Duelist",
    aliases: ["The Knight", "断罪骁骑"],
  },
  {
    kind: "ascendancy",
    en: "Master at Arms",
    cn: "武器大师",
    tw: "武器大師",
    className: "Duelist",
    aliases: ["The Master at Arms", "万兵之主"],
  },

  // Shadow Ascendancies (PoE2 1.0)
  {
    kind: "ascendancy",
    en: "Assassin",
    cn: "刺客",
    tw: "刺客",
    className: "Shadow",
    aliases: ["The Assassin"],
  },
  {
    kind: "ascendancy",
    en: "Infiltrator",
    cn: "潜行者",
    tw: "潛行者",
    className: "Shadow",
    aliases: ["The Infiltrator", "潜伏者"],
  },
] as const;

const BY_EN_LOWER = new Map<string, Poe2ClassI18nEntry>();
for (const entry of POE2_CLASSES_AND_ASCENDANCIES_I18N) {
  BY_EN_LOWER.set(entry.en.toLowerCase(), entry);
}
for (const entry of POE2_CLASSES_AND_ASCENDANCIES_I18N) {
  for (const alias of entry.aliases) {
    if (!/[^\x20-\x7e]/.test(alias)) {
      const key = alias.toLowerCase();
      if (!BY_EN_LOWER.has(key)) {
        BY_EN_LOWER.set(key, entry);
      }
    }
  }
}

const BY_ANY_NAME_TO_EN = new Map<string, string>();
function registerAnyNameKey(raw: string, canonicalEn: string): void {
  const low = raw.trim().toLowerCase();
  if (low.length === 0) {
    return;
  }
  if (!BY_ANY_NAME_TO_EN.has(low)) {
    BY_ANY_NAME_TO_EN.set(low, canonicalEn);
  }
  const folded = foldHan(low);
  if (folded.length > 0 && !BY_ANY_NAME_TO_EN.has(folded)) {
    BY_ANY_NAME_TO_EN.set(folded, canonicalEn);
  }
}
for (const entry of POE2_CLASSES_AND_ASCENDANCIES_I18N) {
  registerAnyNameKey(entry.en, entry.en);
}
for (const entry of POE2_CLASSES_AND_ASCENDANCIES_I18N) {
  registerAnyNameKey(entry.cn, entry.en);
  registerAnyNameKey(entry.tw, entry.en);
}
for (const entry of POE2_CLASSES_AND_ASCENDANCIES_I18N) {
  for (const alias of entry.aliases) {
    registerAnyNameKey(alias, entry.en);
  }
}

export function translatePoe2ClassOrAscendancy(
  enName: string,
  locale: "cn" | "tw" = "cn",
): string | undefined {
  const hit = BY_EN_LOWER.get(enName.trim().toLowerCase());
  if (hit === undefined) {
    return undefined;
  }
  return locale === "tw" ? hit.tw : hit.cn;
}

/**
 * Resolve PoE2 class localization target (`"cn"` | `"tw"`) from a display/worker language tag.
 * Returns `null` when unspecified, blank, or English (`en` / `en-US` / `english`) so callers
 * never inject Chinese fallback text into English or language-agnostic outputs.
 */
export function resolvePoe2ClassLocale(lang: string | undefined | null): "cn" | "tw" | null {
  if (lang === undefined || lang === null) {
    return null;
  }
  const low = lang.trim().toLowerCase();
  if (
    low.length === 0 ||
    low === "en" ||
    low === "english" ||
    low.startsWith("en-") ||
    low.startsWith("en_")
  ) {
    return null;
  }
  if (
    low === "tw" ||
    low === "hk" ||
    low === "cht" ||
    low === "traditional" ||
    low.includes("hant") ||
    low.includes("tw") ||
    low.includes("hk") ||
    low.includes("cht")
  ) {
    return "tw";
  }
  if (
    low === "zh" ||
    low === "cn" ||
    low === "chs" ||
    low === "simplified" ||
    low.startsWith("zh-") ||
    low.startsWith("zh_")
  ) {
    return "cn";
  }
  return null;
}

/**
 * Resolve localized display name for a PoE2 class or ascendancy, automatically falling back
 * to the bundled 1.0 tri-realm dictionary when the engine returns blank, raw English text
 * (including official `"The ..."` EN aliases), or Simplified Chinese / CN aliases under `tw`.
 */
export function resolveLocalizedPoe2ClassName(
  enName: string | undefined | null,
  engineLocalizedName?: string | null,
  locale: "cn" | "tw" = "cn",
): string | undefined {
  const trimmedEn = enName?.trim() ?? "";
  if (trimmedEn.length === 0 || trimmedEn.toLowerCase() === "none") {
    return undefined;
  }
  const enLower = trimmedEn.toLowerCase();
  const entry = BY_EN_LOWER.get(enLower);
  const rawEngine = engineLocalizedName?.trim() ?? "";
  const engineLower = rawEngine.toLowerCase();
  const engineUntranslated =
    rawEngine.length === 0 ||
    engineLower === enLower ||
    engineLower === "none" ||
    (entry !== undefined && BY_EN_LOWER.get(engineLower) === entry);

  if (locale === "tw") {
    if (engineUntranslated) {
      return entry !== undefined ? entry.tw : trimmedEn;
    }
    if (entry !== undefined && rawEngine !== entry.tw) {
      const matchedEn =
        BY_ANY_NAME_TO_EN.get(engineLower) ?? BY_ANY_NAME_TO_EN.get(foldHan(engineLower));
      if (rawEngine === entry.cn || matchedEn === entry.en) {
        return entry.tw;
      }
    }
    return rawEngine;
  }

  // Intentional `cn` contract: only fill missing/untranslated English names; never rewrite
  // already-localized engine text (including Traditional Chinese literals when a TW pack is active).
  if (engineUntranslated) {
    return entry !== undefined ? entry.cn : trimmedEn;
  }
  return rawEngine;
}

/**
 * Reverse-lookup any valid EN / ZH-CN / ZH-TW PoE2 class or ascendancy name or alias
 * (with `foldHan` normalization) to its canonical English name.
 */
export function resolvePoe2ClassOrAscendancyEn(rawName: string): string | undefined {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const low = trimmed.toLowerCase();
  return BY_ANY_NAME_TO_EN.get(low) ?? BY_ANY_NAME_TO_EN.get(foldHan(low));
}

export function searchPoe2ClassOrAscendancyI18n(query: string): readonly Poe2ClassI18nEntry[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return POE2_CLASSES_AND_ASCENDANCIES_I18N;
  }
  const folded = foldHan(needle);
  const matches = (candidate: string): boolean => {
    const low = candidate.toLowerCase();
    return low.includes(needle) || foldHan(low).includes(folded);
  };
  return POE2_CLASSES_AND_ASCENDANCIES_I18N.filter(
    (entry) =>
      matches(entry.en) ||
      matches(entry.cn) ||
      matches(entry.tw) ||
      entry.aliases.some((alias) => matches(alias)),
  );
}
