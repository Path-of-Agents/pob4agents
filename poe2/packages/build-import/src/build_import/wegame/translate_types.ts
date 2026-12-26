// SPDX-License-Identifier: GPL-3.0-only
import { HAS_CJK_RE, ownValue } from "@pob4agents/core";
import { trimTrailingColons } from "./fallback_matchers.js";
import { CATALYST_ZH_TO_EN, RUNE_CN_TO_TW_BRIDGES } from "./tables.js";
import {
  cleanWeGameText,
  normExactWeGameKey,
  normWeGameKey,
  parseLeadingInt,
} from "./text_normalize.js";

const CATALYST_PAREN_RE = /^品质\s*[（(]([^）)]+)[）)]$/;

export const BASE_PREFIX_BRIDGES: ReadonlyArray<readonly [string, string]> = [
  ["符文师匠", "Runemastered "],
  ["符文锻造", "Runeforged "],
  ["符文", "Runeforged "],
];

export const RUNE_NAME_LIKE_RE =
  /(?:\bRune\b|\bRune of\b|\bSoul Core\b|\bIdol\b|\bTalisman\b|^Legacy of\b)/i;

export interface GemCandidate {
  readonly name: string;
  readonly isSupport: boolean;
  readonly gemId: string;
  readonly gameId?: string | undefined;
  readonly skillId: string;
  readonly variantId: string;
  readonly isItemGranted: boolean;
  readonly baseTypeName?: string | undefined;
  readonly baseTypeNameZhCn?: string | undefined;
  readonly baseTypeNameZhTw?: string | undefined;
  readonly zhCn?: string | undefined;
  readonly zhTw?: string | undefined;
}

export interface TranslateGemOptions {
  readonly preferItemGranted?: boolean | undefined;
}

export interface GemResolution {
  readonly candidate: GemCandidate | null;
  readonly ambiguous: boolean;
  readonly warning: string | null;
}

export interface WeGameStatTemplateLayer {
  readonly priority: number;
  readonly entries: ReadonlyArray<readonly [string, string]>;
  readonly preCleaned?: boolean | undefined;
}

export interface WeGameTranslatorCatalog {
  readonly validBases?: readonly string[] | undefined;
  readonly runes?:
    | ReadonlyArray<{
        readonly name: string;
        readonly zhCn?: string | undefined;
        readonly zhTw?: string | undefined;
      }>
    | undefined;
  readonly gems?: readonly GemCandidate[] | undefined;
  readonly zhToBase?: Readonly<Record<string, string>> | undefined;
  readonly zhToBases?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly zhToUnique?: Readonly<Record<string, string>> | undefined;
  readonly zhToInstill?: Readonly<Record<string, string>> | undefined;
  readonly zhToPassive?: Readonly<Record<string, string>> | undefined;
  readonly passiveByStringId?: Readonly<Record<string, string>> | undefined;
  readonly zhStatsExact?: Readonly<Record<string, string>> | undefined;
  readonly zhStatTemplates?: Readonly<Record<string, string>> | undefined;
  readonly zhStatTemplateLayers?: readonly WeGameStatTemplateLayer[] | undefined;
}

export function formatWeGameQualityLine(rawName: string, rawVal: string): string | null {
  const name = trimTrailingColons(cleanWeGameText(rawName).trim()).trim();
  const val = rawVal.trim();
  if (val.length === 0) {
    return null;
  }
  if (name === "" || name === "Quality" || name === "品质" || name === "品質") {
    const num = parseLeadingInt(val);
    return num !== null ? `Quality: ${num}` : null;
  }
  if (name.startsWith("Quality (") && name.endsWith(" Modifiers)")) {
    return `${name}: ${val}`;
  }
  const folded = normWeGameKey(name);
  const m = CATALYST_PAREN_RE.exec(folded);
  if (m?.[1] !== undefined) {
    const inner = m[1]
      .trim()
      .replace(/(?:词缀|效果)$/, "")
      .trim();
    const enCat = ownValue(CATALYST_ZH_TO_EN, inner);
    if (enCat !== undefined) {
      return `Quality (${enCat} Modifiers): ${val}`;
    }
  }
  return `Note: ${name}: ${val}`;
}

export interface RuneLookupMaps {
  readonly runesByZh: ReadonlyMap<string, string>;
  readonly knownRuneNames: ReadonlySet<string>;
  readonly itemsByZhExact: ReadonlyMap<string, string>;
  readonly itemsByZh: ReadonlyMap<string, string>;
  readonly uniquesByZhExact: ReadonlyMap<string, string>;
  readonly uniquesByZh: ReadonlyMap<string, string>;
}

export function translateWeGameRunePure(
  rawName: string,
  maps: RuneLookupMaps,
): { readonly translated: string; readonly matched: boolean } {
  const cleaned = cleanWeGameText(rawName);
  if (cleaned.length === 0 || cleaned.toLowerCase() === "none") {
    return { translated: "", matched: true };
  }
  if (!HAS_CJK_RE.test(cleaned)) {
    return { translated: cleaned, matched: true };
  }
  const exactKey = normExactWeGameKey(cleaned);
  const key = normWeGameKey(cleaned);
  const hit = maps.runesByZh.get(key);
  if (hit !== undefined) {
    return { translated: hit, matched: true };
  }
  let bridged = key;
  for (const [cnTok, twTok] of RUNE_CN_TO_TW_BRIDGES) {
    if (bridged.includes(cnTok)) {
      const cand = bridged.replaceAll(cnTok, twTok);
      const mapped = maps.runesByZh.get(cand);
      if (mapped !== undefined) {
        return { translated: mapped, matched: true };
      }
      bridged = cand;
    }
  }
  const finalHit = maps.runesByZh.get(bridged);
  if (finalHit !== undefined) {
    return { translated: finalHit, matched: true };
  }
  const itemOrUniqueHit =
    maps.itemsByZhExact.get(exactKey) ??
    maps.itemsByZh.get(key) ??
    maps.itemsByZh.get(bridged) ??
    maps.uniquesByZhExact.get(exactKey) ??
    maps.uniquesByZh.get(key);
  if (
    itemOrUniqueHit !== undefined &&
    (maps.knownRuneNames.has(itemOrUniqueHit) || RUNE_NAME_LIKE_RE.test(itemOrUniqueHit))
  ) {
    return { translated: itemOrUniqueHit, matched: true };
  }
  return { translated: cleaned, matched: false };
}
