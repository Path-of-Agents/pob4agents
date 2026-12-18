// SPDX-License-Identifier: GPL-3.0-only
import type { DarknessSignal, EmotionSupportConflictKind } from "@pob4agents/schema";
import { foldHan } from "../i18n/han_fold.js";

/**
 * PoE2 1.0 Darkness passive node IDs verified in PoB2 v0.26.0 `TreeData/1_0/tree.lua`.
 * Excludes legacy Nightguard (`14793` Embrace the Night) and unrelated chaos/minion/Demonflame
 * notables whose names contain "Darkness".
 */
export const DARKNESS_PASSIVE_NODE_IDS: ReadonlySet<number> = new Set([
  63282, // Dark Fortune (Assassin)
  10414, // Darkness Effect (Assassin)
  162, // Ambush Damage and Maximum Darkness
  20445, // Maximum Darkness
  50587, // Maximum Darkness
  47569, // A Debt to Darkness
  49819, // Commandments of Silence
  8478, // Weapon Mastery: Malice (Master at Arms)
]);

const DARKNESS_PASSIVE_NODE_LABELS = new Map<number, string>([
  [63282, "Dark Fortune"],
  [10414, "Darkness Effect"],
  [162, "Ambush Damage and Maximum Darkness"],
  [20445, "Maximum Darkness"],
  [50587, "Maximum Darkness"],
  [47569, "A Debt to Darkness"],
  [49819, "Commandments of Silence"],
  [8478, "Weapon Mastery: Malice"],
]);

/** False-positive node IDs that must NEVER trigger 1.0 Darkness emotion-resource detection. */
export const DARKNESS_FALSE_POSITIVE_NODE_IDS: ReadonlySet<number> = new Set([
  14793, // Embrace the Night (Nightguard, replaced old Chayula Darkness)
  8957, // Right Hand of Darkness (chaos/minion)
  19644, // Left Hand of Darkness (chaos/minion)
  61267, // Mastered Darkness (Infernalist Demonflame)
]);

const DARKNESS_FALSE_POSITIVE_NAMES_LOW: ReadonlySet<string> = new Set([
  "embrace the night",
  "embrace the darkness",
  "right hand of darkness",
  "left hand of darkness",
  "mastered darkness",
  "against the darkness",
  "darkness enthroned",
  "vestige of darkness",
  "拥抱黑夜",
  "拥抱黑暗",
  "抗衡黑暗",
  "黑暗王座",
]);

const DARKNESS_SKILL_IDS_LOW: ReadonlySet<string> = new Set([
  "eclipseplayer",
  "grimbargainplayer",
  "cloakofdarknessplayer",
  "engulfedindarknessplayer",
  "engulfedindarknessfromhitwithchaosskillsplayer",
  "bladeofnightplayer",
  "duplicityplayer",
  "nightmareplayer",
  "nulltrapthrowplayer",
  "shadowextractionplayer",
  "supportconcealplayer",
  "supportdarktortureplayer",
]);

const DARKNESS_SUPPORT_IDS_LOW: ReadonlySet<string> = new Set([
  "supportconcealplayer",
  "supportdarktortureplayer",
]);

const DARKNESS_SKILL_NAMES_LOW: ReadonlySet<string> = new Set([
  "eclipse",
  "grim bargain",
  "cloak of darkness",
  "grasp of darkness",
  "blade of night",
  "duplicity",
  "nightmare",
  "null trap",
  "shadow extraction",
  "月蚀",
  "月蚀（辅）",
  "月蚀(辅)",
  "黑暗斗篷",
  "暗影斗篷",
  "黑暗之握",
  "暗夜之刃",
  "阴森交易",
]);

const DARKNESS_SUPPORT_NAMES_LOW: ReadonlySet<string> = new Set([
  "conceal",
  "dark torture",
  "隐匿",
  "暗黑折磨",
]);

const RAGE_GAIN_SUPPORT_IDS_LOW: ReadonlySet<string> = new Set([
  "supportrageplayer",
  "supportrageplayertwo",
  "supportrageplayerthree",
  "supportbloodrageplayer",
  "supportragingcryplayer",
  "supportrelentlessrageplayer",
  "supporthelbrymshideplayer",
  "metadata/items/gems/skillgemragesupport",
  "metadata/items/gems/skillgembloodragesupport",
  "metadata/items/gems/skillgemragingcrysupport",
  "metadata/items/gems/skillgemrelentlessragesupport",
  "metadata/items/gems/skillgemhelbrymshidesupport",
]);

const RAGE_GAIN_SUPPORT_NAMES_LOW: ReadonlySet<string> = new Set([
  "rage",
  "rage i",
  "rage ii",
  "rage iii",
  "bloodthirst",
  "raging cry",
  "relentless rage",
  "helbrym's hide",
  "fount of rage",
  "怒火",
  "怒火 i",
  "怒火 ii",
  "怒火 iii",
  "盛怒",
  "盛怒 i",
  "盛怒 ii",
  "盛怒 iii",
  "嗜血",
  "狂怒战吼",
  "无情怒火",
  "怒火之泉",
]);

const INNER_RAGE_BRIDGE_IDS_LOW: ReadonlySet<string> = new Set([
  "supportdeathsfuryplayer",
  "metadata/items/gems/skillgemdeathsfurysupport",
  "metadata/items/gems/supportgeminnerrage",
  "deathsfurysupport",
]);

const INNER_RAGE_BRIDGE_NAMES_LOW: ReadonlySet<string> = new Set([
  "inner rage",
  "内在怒火",
  "内蕴怒火",
]);

export interface KnownRageUniqueInfo {
  readonly name: string;
  readonly defaultRequiredStr?: number | undefined;
}

const KNOWN_RAGE_UNIQUES = new Map<string, KnownRageUniqueInfo>([
  ["meginord's girdle", { name: "Meginord's Girdle", defaultRequiredStr: 200 }],
  ["梅吉诺德的力量泉源", { name: "Meginord's Girdle", defaultRequiredStr: 200 }],
  ["bristleboar", { name: "Bristleboar" }],
  ["棘体猪肤", { name: "Bristleboar" }],
  ["blood of the warrior", { name: "Blood of the Warrior" }],
  ["hateforge", { name: "Hateforge" }],
  ["怨恨锻炉", { name: "Hateforge" }],
  ["horns of bynden", { name: "Horns of Bynden" }],
  ["wings of caelyn", { name: "Wings of Caelyn" }],
]);

/** Official Trade2 stat ID suffixes known to grant Rage (explicit/desecrated/fractured/rune/crafted). */
export const RAGE_GAIN_TRADE_STAT_SUFFIXES: ReadonlySet<string> = new Set([
  "stat_2709367754", // Gain # Rage on Melee Hit
  "stat_3292710273", // Gain # Rage when Hit by an Enemy
]);

const MAX_MOD_LINE_SCAN_CHARS = 512;

// Strictly linear O(n) patterns (no nested quantifiers, no unbounded wildcards).
const EN_DARKNESS_NODE_STAT_RE =
  /(?:\+\d{1,3}\s+to\s+maximum\s+darkness|\bregenerate\s+\d{1,3}\s+darkness\s+per\s+second\b|\bdarkness\s+remnants?\b|\bconsume\s+darkness\b|\bper\s+darkness\s+spent\b)/i;
const ZH_DARKNESS_NODE_STAT_RE = /(?:黑暗上限|每秒回复\s*\d{1,3}\s*点?黑暗|消耗黑暗|黑暗残片)/;
const EN_DARKNESS_ITEM_STAT_RE =
  /(?:\+\(?\d{1,3}(?:-\d{1,3})?\)?\s+to\s+maximum\s+darkness|\bgain\s+(?:\(\d{1,3}-\d{1,3}\)|\d{1,3}|#)\s+darkness\s+on\s+hit\b|\btrigger\s+engulf\s+in\s+darkness\b)/i;
const ZH_DARKNESS_ITEM_STAT_RE =
  /(?:黑暗上限|击中时获得\s*(?:\(\d{1,3}-\d{1,3}\)|\d{1,3}|#)\s*点?黑暗|触发黑暗环绕)/;

const EN_RAGE_GAIN_NUM_RE =
  /\b(?:gain|gains|grant|grants)\s+(?:\(\d{1,3}-\d{1,3}\)|\d{1,3}(?:-\d{1,3})?|#)\s+rage\b/i;
const EN_RAGE_REGEN_RE =
  /\bregenerate\s+(?:\(\d{1,3}(?:\.\d{1,2})?-\d{1,3}(?:\.\d{1,2})?\)|\d{1,3}(?:\.\d{1,2})?|#)\s+rage\s+per\s+second\b/i;
const EN_RAGE_MAX_GAIN_RE =
  /\b(?:gain|gains|grant|grants)\s+(?:up\s+to\s+your\s+)?maximum\s+rage\b/i;
const EN_RAGE_ON_HIT_TEXT_RE = /\b(?:grant|grants|gain|gains)\s+rage\s+(?:on|when)\b/i;
const ZH_RAGE_GAIN_RE =
  /(?:获得|产生|回复)\s*(?:\(\d{1,3}-\d{1,3}\)|\d{1,3}(?:-\d{1,3})?|#)\s*点?(?:怒火|盛怒)/;
const ZH_RAGE_REGEN_RE =
  /每秒回复\s*(?:\(\d{1,3}(?:\.\d{1,2})?-\d{1,3}(?:\.\d{1,2})?\)|\d{1,3}(?:\.\d{1,2})?|#)\s*点?(?:怒火|盛怒)/;

const EN_STR_GATE_RE = /\bif\s+you\s+have\s+at\s+least\s+(\d{1,4})\s+strength\b/i;
const ZH_STR_GATE_RE = /(?:至少拥有|拥有至少|力量不低于|力量至少|力量达到)\s*(\d{1,4})\s*点?力量?/;

const NON_PLAYER_RAGE_EXCLUSIONS = [
  "companions in your presence",
  "allies in your presence",
  "minions ",
  "minion ",
  "cannot gain rage",
  "no rage effect",
  "友军",
  "伙伴",
  "召唤生物",
  "你的召唤物",
  "无法获得怒火",
  "无法获得盛怒",
] as const;

const LEGACY_DARKNESS_EXCLUSIONS = [
  "nightguard",
  "old_darkness",
  "you have no spirit",
  "darkness reservation",
  "夜卫",
] as const;

const WRAP_PREV_END_TOKENS: ReadonlySet<string> = new Set([
  "every",
  "if",
  "when",
  "while",
  "with",
  "for",
  "per",
  "of",
  "to",
  "at",
  "least",
]);

function stripLeadingBraceTagsLinear(raw: string): string {
  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && (raw.charCodeAt(i) === 32 || raw.charCodeAt(i) === 9)) {
      i += 1;
    }
    if (i < len && raw.charCodeAt(i) === 123) {
      const close = raw.indexOf("}", i + 1);
      if (close > i) {
        i = close + 1;
        continue;
      }
    }
    break;
  }
  return raw.slice(i).trim();
}

function collapseSpacesLinear(text: string): string {
  const capped =
    text.length > MAX_MOD_LINE_SCAN_CHARS ? text.slice(0, MAX_MOD_LINE_SCAN_CHARS) : text;
  let out = "";
  let prevSpace = false;
  for (let i = 0; i < capped.length; i += 1) {
    const ch = capped.charCodeAt(i);
    const isWs = ch === 32 || ch === 9 || ch === 10 || ch === 13;
    if (isWs) {
      if (!prevSpace && out.length > 0) {
        out += " ";
        prevSpace = true;
      }
    } else {
      out += capped[i] ?? "";
      prevSpace = false;
    }
  }
  return out.endsWith(" ") ? out.slice(0, -1) : out;
}

function normalizeNameKey(raw: string): string {
  const folded = foldHan(raw.trim()).toLowerCase();
  const collapsed = collapseSpacesLinear(folded);
  return collapsed.endsWith(" support") ? collapsed.slice(0, -8).trim() : collapsed;
}

function isWrappedContinuationLine(prevLine: string, nextLine: string): boolean {
  if (prevLine.length === 0 || nextLine.length === 0) {
    return false;
  }
  const firstCode = nextLine.charCodeAt(0);
  const startsLowerAscii = firstCode >= 97 && firstCode <= 122;
  if (!startsLowerAscii) {
    return false;
  }
  const lastSpace = prevLine.lastIndexOf(" ");
  const lastWord = (lastSpace >= 0 ? prevLine.slice(lastSpace + 1) : prevLine).toLowerCase();
  return (
    WRAP_PREV_END_TOKENS.has(lastWord) ||
    nextLine.startsWith("if you have at least ") ||
    nextLine.startsWith("second if ")
  );
}

/**
 * Linearly normalize raw item/passive modifier text into clean single lines, stripping
 * leading PoB `{...}` tags and rejoining WeGame/clipboard wrapped continuation lines.
 */
export function normalizeWrappedModLines(rawText: string): string[] {
  if (rawText.length === 0) {
    return [];
  }
  const out: string[] = [];
  const rawLines = rawText.split(/\r?\n/);
  for (const rawLine of rawLines) {
    const cleaned = collapseSpacesLinear(stripLeadingBraceTagsLinear(rawLine));
    if (cleaned.length === 0) {
      continue;
    }
    const prev = out[out.length - 1];
    if (prev !== undefined && isWrappedContinuationLine(prev, cleaned)) {
      out[out.length - 1] = collapseSpacesLinear(`${prev} ${cleaned}`);
    } else {
      out.push(cleaned);
    }
  }
  return out;
}

export interface DarknessPassiveTextInput {
  readonly id?: number | undefined;
  readonly name?: string | undefined;
  readonly stats?: readonly string[] | undefined;
}

export interface DarknessSkillInput {
  readonly name?: string | undefined;
  readonly skillId?: string | undefined;
  readonly gemId?: string | undefined;
  readonly isSupport?: boolean | undefined;
}

export interface DarknessItemInput {
  readonly slotName?: string | undefined;
  readonly itemName?: string | undefined;
  readonly nameZh?: string | undefined;
  readonly rawText?: string | undefined;
}

export interface DetectDarknessBuildInput {
  readonly allocatedNodeIds?: readonly number[] | undefined;
  readonly allocatedNodeTexts?: readonly DarknessPassiveTextInput[] | undefined;
  readonly enabledSkills?: readonly DarknessSkillInput[] | undefined;
  readonly equippedItems?: readonly DarknessItemInput[] | undefined;
}

export interface DarknessBuildState {
  readonly active: boolean;
  readonly signals: readonly DarknessSignal[];
}

function isFalsePositiveDarknessName(rawName: string): boolean {
  const key = normalizeNameKey(rawName);
  if (key.length === 0) {
    return false;
  }
  if (DARKNESS_FALSE_POSITIVE_NAMES_LOW.has(key)) {
    return true;
  }
  for (const fp of DARKNESS_FALSE_POSITIVE_NAMES_LOW) {
    if (key.includes(fp)) {
      return true;
    }
  }
  return false;
}

function containsLegacyDarknessExclusion(lowerText: string): boolean {
  for (const excl of LEGACY_DARKNESS_EXCLUSIONS) {
    if (lowerText.includes(excl)) {
      return true;
    }
  }
  return false;
}

/**
 * Determine whether a PoE2 1.0 build actively uses the Shadow/Assassin Darkness emotion resource.
 * Strictly ignores legacy Nightguard (`Embrace the Night` #14793) and false-positive names.
 */
export function detectDarknessBuildState(input: DetectDarknessBuildInput): DarknessBuildState {
  const signals: DarknessSignal[] = [];
  const seen = new Set<string>();
  const pushSignal = (signal: DarknessSignal): void => {
    const key = `${signal.kind}:${signal.source.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      signals.push(signal);
    }
  };

  for (const rawId of input.allocatedNodeIds ?? []) {
    const id = Math.trunc(rawId);
    if (DARKNESS_FALSE_POSITIVE_NODE_IDS.has(id)) {
      continue;
    }
    if (DARKNESS_PASSIVE_NODE_IDS.has(id)) {
      const label = DARKNESS_PASSIVE_NODE_LABELS.get(id) ?? `Node #${id}`;
      pushSignal({
        kind: "passive_node",
        source: label,
        detail: `Allocated Darkness passive #${id} (${label})`,
      });
    }
  }

  for (const node of input.allocatedNodeTexts ?? []) {
    if (node.id !== undefined && DARKNESS_FALSE_POSITIVE_NODE_IDS.has(Math.trunc(node.id))) {
      continue;
    }
    const nodeName = (node.name ?? "").trim();
    if (nodeName.length > 0 && isFalsePositiveDarknessName(nodeName)) {
      continue;
    }
    for (const stat of node.stats ?? []) {
      const clean = collapseSpacesLinear(stripLeadingBraceTagsLinear(stat));
      const low = foldHan(clean).toLowerCase();
      if (low.length === 0 || containsLegacyDarknessExclusion(low)) {
        continue;
      }
      if (EN_DARKNESS_NODE_STAT_RE.test(clean) || ZH_DARKNESS_NODE_STAT_RE.test(low)) {
        pushSignal({
          kind: "passive_node",
          source: nodeName || (node.id !== undefined ? `Node #${node.id}` : "Passive"),
          detail: clean,
        });
        break;
      }
    }
  }

  for (const skill of input.enabledSkills ?? []) {
    const skillIdLow = (skill.skillId ?? "").trim().toLowerCase();
    const gemIdLow = (skill.gemId ?? "").trim().toLowerCase();
    const nameRaw = (skill.name ?? "").trim();
    const nameLow = normalizeNameKey(nameRaw);
    const isSupportId =
      DARKNESS_SUPPORT_IDS_LOW.has(skillIdLow) ||
      DARKNESS_SUPPORT_NAMES_LOW.has(nameLow) ||
      skill.isSupport === true;
    const matched =
      DARKNESS_SKILL_IDS_LOW.has(skillIdLow) ||
      skillIdLow.startsWith("engulfedindarkness") ||
      DARKNESS_SKILL_IDS_LOW.has(gemIdLow) ||
      DARKNESS_SKILL_NAMES_LOW.has(nameLow) ||
      DARKNESS_SUPPORT_NAMES_LOW.has(nameLow);
    if (matched) {
      const label = nameRaw || skill.skillId || skill.gemId || "Darkness Skill";
      pushSignal({
        kind: isSupportId ? "support" : "skill",
        source: label,
        detail: `Enabled Darkness ${isSupportId ? "support" : "skill"} \`${label}\``,
      });
    }
  }

  for (const item of input.equippedItems ?? []) {
    const itemLabel = (item.itemName ?? "").trim();
    const zhLabel = (item.nameZh ?? "").trim();
    if (isFalsePositiveDarknessName(`${itemLabel} ${zhLabel}`)) {
      continue;
    }
    const raw = item.rawText ?? "";
    if (raw.length === 0) {
      continue;
    }
    for (const line of normalizeWrappedModLines(raw)) {
      const low = foldHan(line).toLowerCase();
      if (containsLegacyDarknessExclusion(low)) {
        continue;
      }
      if (EN_DARKNESS_ITEM_STAT_RE.test(line) || ZH_DARKNESS_ITEM_STAT_RE.test(low)) {
        const src = item.slotName
          ? `${item.slotName} (${itemLabel || "Item"})`
          : itemLabel || "Item";
        pushSignal({ kind: "item", source: src, detail: line });
        break;
      }
    }
  }

  return { active: signals.length > 0, signals };
}

export interface SupportEmotionCandidate {
  readonly name?: string | undefined;
  readonly skillId?: string | undefined;
  readonly gemId?: string | undefined;
}

/**
 * Classify a support gem relative to Darkness:
 * - `"darkness_to_rage_bridge"` for `Inner Rage` (`SupportDeathsFuryPlayer`)
 * - `"darkness_rage_conflict"` for Rage-gaining supports (`Rage I/II/III`, `Bloodthirst`, etc.)
 * - `null` for all other supports (including Rage-spenders like `Rageforged`, `Enraged Warcry`).
 */
export function classifySupportEmotionConflict(
  candidate: SupportEmotionCandidate,
): EmotionSupportConflictKind | null {
  const skillIdLow = (candidate.skillId ?? "").trim().toLowerCase();
  const gemIdLow = (candidate.gemId ?? "").trim().toLowerCase();
  const nameLow = normalizeNameKey(candidate.name ?? "");

  if (
    INNER_RAGE_BRIDGE_IDS_LOW.has(skillIdLow) ||
    INNER_RAGE_BRIDGE_IDS_LOW.has(gemIdLow) ||
    INNER_RAGE_BRIDGE_NAMES_LOW.has(nameLow)
  ) {
    return "darkness_to_rage_bridge";
  }

  if (
    RAGE_GAIN_SUPPORT_IDS_LOW.has(skillIdLow) ||
    RAGE_GAIN_SUPPORT_IDS_LOW.has(gemIdLow) ||
    RAGE_GAIN_SUPPORT_NAMES_LOW.has(nameLow)
  ) {
    return "darkness_rage_conflict";
  }

  return null;
}

export interface RageGainModMatch {
  readonly line: string;
  readonly requiredStr?: number | undefined;
}

/**
 * Linearly detect whether a modifier line grants Rage to the player (EN + CN/TW),
 * excluding ally/companion/minion lines and Rage-spending/cap/effect-only lines.
 * Parses optional Strength thresholds (`if you have at least N Strength`).
 */
export function matchPlayerRageGainMod(rawLine: string): RageGainModMatch | null {
  const line = collapseSpacesLinear(stripLeadingBraceTagsLinear(rawLine));
  if (line.length === 0) {
    return null;
  }
  const low = foldHan(line).toLowerCase();
  if (!low.includes("rage") && !low.includes("怒火") && !low.includes("盛怒")) {
    return null;
  }
  for (const excl of NON_PLAYER_RAGE_EXCLUSIONS) {
    if (low.includes(excl)) {
      return null;
    }
  }

  const matched =
    EN_RAGE_GAIN_NUM_RE.test(line) ||
    EN_RAGE_REGEN_RE.test(line) ||
    EN_RAGE_MAX_GAIN_RE.test(line) ||
    EN_RAGE_ON_HIT_TEXT_RE.test(line) ||
    ZH_RAGE_GAIN_RE.test(low) ||
    ZH_RAGE_REGEN_RE.test(low);
  if (!matched) {
    return null;
  }

  let requiredStr: number | undefined;
  const enStr = EN_STR_GATE_RE.exec(line);
  if (enStr?.[1] !== undefined) {
    const parsed = Number.parseInt(enStr[1], 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      requiredStr = parsed;
    }
  } else {
    const zhStr = ZH_STR_GATE_RE.exec(low);
    if (zhStr?.[1] !== undefined) {
      const parsed = Number.parseInt(zhStr[1], 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        requiredStr = parsed;
      }
    }
  }

  return requiredStr !== undefined ? { line, requiredStr } : { line };
}

/** Check whether a Trade2 stat ID (e.g. `desecrated.stat_2709367754`) is a known Rage-gain stat. */
export function isRageGainTradeStatId(statId: string): boolean {
  const trimmed = statId.trim().toLowerCase();
  if (trimmed.length === 0) {
    return false;
  }
  const dotIdx = trimmed.lastIndexOf(".");
  const suffix = dotIdx >= 0 ? trimmed.slice(dotIdx + 1) : trimmed;
  return RAGE_GAIN_TRADE_STAT_SUFFIXES.has(suffix);
}

/** Check whether a Trade2 stat filter grants Rage by stat ID or human label. */
export function isRageGainTradeFilter(statId: string, label?: string): boolean {
  if (isRageGainTradeStatId(statId)) {
    return true;
  }
  return label !== undefined && matchPlayerRageGainMod(label) !== null;
}

/** Classify a known Rage-gaining unique item name (EN or CN/TW). */
export function classifyKnownRageUnique(rawName: string): KnownRageUniqueInfo | null {
  const key = normalizeNameKey(rawName);
  if (key.length === 0) {
    return null;
  }
  const direct = KNOWN_RAGE_UNIQUES.get(key);
  if (direct !== undefined) {
    return direct;
  }
  for (const [k, info] of KNOWN_RAGE_UNIQUES) {
    if (key.startsWith(`${k},`) || key.startsWith(`${k} (`) || key.includes(k)) {
      return info;
    }
  }
  return null;
}
