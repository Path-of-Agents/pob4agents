// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, HAS_CJK_RE, ownValue, POE1_ZH_TO_POE2_ALIAS } from "@pob4agents/core";
import {
  matchBuiltinStatPattern,
  splitLeadingModTags,
  WeGameStatTemplateIndex,
} from "./stat_patterns.js";
import {
  BUNDLED_COMMON_BASES,
  BUNDLED_COMMON_UNIQUES,
  CATALYST_ZH_TO_EN,
  RUNE_CN_OVERRIDES,
  RUNE_CN_TO_TW_BRIDGES,
} from "./tables.js";

export { HAS_CJK_RE, matchBuiltinStatPattern, splitLeadingModTags, WeGameStatTemplateIndex };

const CATALYST_PAREN_RE = /^品质\s*[（(]([^）)]+)[）)]$/;
const ROLL_RANGE_RE = / \(([0-9.+-]+)\)/g;
const LEADING_INT_RE = /^\s*\+?(\d+)/;
const SHAMAN_PREFIX_RE = /^(?:羁绊|羈絆|Bonded)\s*[:：]\s*/i;
const PROGRESS_COUNTER_RE = /(?:BrokenFace|毁面首领|毀面首領|Broken Boss Faces)/i;
const SKILL_LEVEL_AFTER_RE = /^所有(.+?)技能等级\s*([+-]?\d+)$/;
const SKILL_LEVEL_BEFORE_RE = /^([+-]?\d+)\s*所有(.+?)技能等级$/;

const BASE_PREFIX_BRIDGES: ReadonlyArray<readonly [string, string]> = [
  ["符文师匠", "Runemastered "],
  ["符文锻造", "Runeforged "],
];

function signVal(val: string): string {
  return val.startsWith("+") || val.startsWith("-") ? val : `+${val}`;
}

export function normWeGameKey(text: string): string {
  const romanNorm = text
    .replaceAll("Ⅰ", "I")
    .replaceAll("Ⅱ", "II")
    .replaceAll("Ⅲ", "III")
    .replaceAll("Ⅳ", "IV")
    .replaceAll("Ⅴ", "V");
  return foldHan(romanNorm).trim();
}

export function cleanWeGameText(raw: string): string {
  if (raw.length === 0) {
    return "";
  }
  const parts: string[] = [];
  let rest = raw;
  while (rest.length > 0) {
    const start = rest.indexOf("[");
    if (start < 0) {
      parts.push(rest);
      break;
    }
    parts.push(rest.slice(0, start));
    const end = rest.indexOf("]", start);
    if (end < 0) {
      parts.push(rest.slice(start));
      break;
    }
    const inner = rest.slice(start + 1, end);
    const barIdx = inner.lastIndexOf("|");
    parts.push(barIdx >= 0 ? inner.slice(barIdx + 1) : inner);
    rest = rest.slice(end + 1);
  }
  return parts
    .join("")
    .replace(ROLL_RANGE_RE, (full, inner: string) => (inner.includes("-") ? "" : full))
    .trim();
}

export function hasShamanBondedMarker(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.includes("ShamanOnlyMods")) {
    return true;
  }
  const { body } = splitLeadingModTags(trimmed);
  const cleaned = cleanWeGameText(body);
  return SHAMAN_PREFIX_RE.test(cleaned) || cleaned.startsWith("羁绊") || cleaned.startsWith("羈絆");
}

export function stripShamanBondedPrefix(cleaned: string): string {
  return cleaned.trim().replace(SHAMAN_PREFIX_RE, "");
}

export function isProgressCounterStat(raw: string): boolean {
  return PROGRESS_COUNTER_RE.test(raw);
}

export function parseLeadingInt(raw: string | null | undefined): number | null {
  if (raw === undefined || raw === null || raw.length === 0) {
    return null;
  }
  const m = LEADING_INT_RE.exec(raw.trim());
  return m?.[1] !== undefined ? Number.parseInt(m[1], 10) : null;
}

export interface GemCandidate {
  readonly name: string;
  readonly isSupport: boolean;
  readonly gemId: string;
  readonly gameId?: string | undefined;
  readonly skillId: string;
  readonly variantId: string;
  readonly isItemGranted: boolean;
  readonly baseTypeName?: string | undefined;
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
  readonly zhToUnique?: Readonly<Record<string, string>> | undefined;
  readonly zhStatsExact?: Readonly<Record<string, string>> | undefined;
  readonly zhStatTemplates?: Readonly<Record<string, string>> | undefined;
}

/**
 * Pure CN/TW -> PoB2 EN reverse translator for WeGame build conversion.
 */
export class WeGameTranslator {
  private readonly runesByZh = new Map<string, string>();
  private readonly itemsByZh = new Map<string, string>();
  private readonly uniquesByZh = new Map<string, string>();
  private readonly statsExact = new Map<string, string>();
  private readonly statTemplates = new WeGameStatTemplateIndex();
  private readonly gemsByKey = new Map<string, GemCandidate[]>();
  readonly validPoe2Bases: ReadonlySet<string>;

  constructor(catalog: WeGameTranslatorCatalog = {}) {
    this.validPoe2Bases = new Set(catalog.validBases ?? []);

    for (const [zh, en] of Object.entries(BUNDLED_COMMON_BASES)) {
      if (this.validPoe2Bases.size === 0 || this.validPoe2Bases.has(en)) {
        this.itemsByZh.set(normWeGameKey(zh), en);
      }
    }
    for (const [zh, en] of Object.entries(BUNDLED_COMMON_UNIQUES)) {
      this.uniquesByZh.set(normWeGameKey(zh), en);
    }
    for (const [zh, en] of Object.entries(RUNE_CN_OVERRIDES)) {
      this.runesByZh.set(normWeGameKey(zh), en);
    }
    for (const [poe1Zh, alias] of Object.entries(POE1_ZH_TO_POE2_ALIAS)) {
      const [enCanonical, poe2Zh] = alias;
      if (this.validPoe2Bases.size > 0 && this.validPoe2Bases.has(enCanonical)) {
        if (!this.itemsByZh.has(normWeGameKey(poe1Zh))) {
          this.itemsByZh.set(normWeGameKey(poe1Zh), enCanonical);
        }
        if (!this.itemsByZh.has(normWeGameKey(poe2Zh))) {
          this.itemsByZh.set(normWeGameKey(poe2Zh), enCanonical);
        }
      }
    }

    for (const [zh, en] of Object.entries(catalog.zhToBase ?? {})) {
      if (this.validPoe2Bases.size === 0 || this.validPoe2Bases.has(en)) {
        this.itemsByZh.set(normWeGameKey(zh), en);
      }
    }
    for (const [zh, en] of Object.entries(catalog.zhToUnique ?? {})) {
      this.uniquesByZh.set(normWeGameKey(zh), en);
    }
    for (const [zh, en] of Object.entries(catalog.zhStatsExact ?? {})) {
      this.statsExact.set(normWeGameKey(zh), en);
    }
    for (const [zhTmpl, enTmpl] of Object.entries(catalog.zhStatTemplates ?? {})) {
      this.statTemplates.register(zhTmpl, enTmpl, true);
    }
    for (const r of catalog.runes ?? []) {
      this.runesByZh.set(r.name.toLowerCase(), r.name);
      if (r.zhTw !== undefined && r.zhTw.length > 0 && !this.runesByZh.has(normWeGameKey(r.zhTw))) {
        this.runesByZh.set(normWeGameKey(r.zhTw), r.name);
      }
      if (r.zhCn !== undefined && r.zhCn.length > 0) {
        this.runesByZh.set(normWeGameKey(r.zhCn), r.name);
      }
    }
    for (const g of catalog.gems ?? []) {
      this.registerGem(g.name, g);
      if (g.baseTypeName !== undefined && g.baseTypeName.length > 0 && g.baseTypeName !== g.name) {
        this.registerGem(g.baseTypeName, g);
      }
      if (g.zhTw !== undefined && g.zhTw.length > 0) {
        this.registerGem(g.zhTw, g);
      }
      if (g.zhCn !== undefined && g.zhCn.length > 0) {
        this.registerGem(g.zhCn, g);
      }
    }
  }

  private gemKey(label: string, isSupport: boolean): string {
    return `${isSupport ? "S" : "A"}::${label}`;
  }

  private registerGem(label: string, cand: GemCandidate): void {
    for (const k of [label.trim(), normWeGameKey(label)]) {
      if (k.length === 0) {
        continue;
      }
      const key = this.gemKey(k, cand.isSupport);
      const bucket = this.gemsByKey.get(key) ?? [];
      if (!bucket.some((c) => c.skillId === cand.skillId && c.gemId === cand.gemId)) {
        bucket.push(cand);
      }
      this.gemsByKey.set(key, bucket);
    }
  }

  translateRune(rawName: string): { readonly translated: string; readonly matched: boolean } {
    const cleaned = cleanWeGameText(rawName);
    if (cleaned.length === 0 || cleaned.toLowerCase() === "none") {
      return { translated: "", matched: true };
    }
    if (!HAS_CJK_RE.test(cleaned)) {
      return { translated: cleaned, matched: true };
    }
    const key = normWeGameKey(cleaned);
    const hit = this.runesByZh.get(key);
    if (hit !== undefined) {
      return { translated: hit, matched: true };
    }
    let bridged = key;
    for (const [cnTok, twTok] of RUNE_CN_TO_TW_BRIDGES) {
      if (bridged.includes(cnTok)) {
        const cand = bridged.replaceAll(cnTok, twTok);
        const mapped = this.runesByZh.get(cand);
        if (mapped !== undefined) {
          return { translated: mapped, matched: true };
        }
        bridged = cand;
      }
    }
    const finalHit = this.runesByZh.get(bridged);
    return finalHit !== undefined
      ? { translated: finalHit, matched: true }
      : { translated: cleaned, matched: false };
  }

  translateItemName(
    rawName: string,
    isUnique = false,
  ): { readonly translated: string; readonly matched: boolean } {
    const cleaned = cleanWeGameText(rawName);
    if (cleaned.length === 0) {
      return { translated: "", matched: true };
    }
    if (!HAS_CJK_RE.test(cleaned)) {
      return { translated: cleaned, matched: true };
    }
    const key = normWeGameKey(cleaned);
    if (isUnique) {
      const u = this.uniquesByZh.get(key);
      if (u !== undefined) {
        return { translated: u, matched: true };
      }
    }
    const base = this.itemsByZh.get(key);
    if (base !== undefined) {
      return { translated: base, matched: true };
    }
    for (const [zhPref, enPref] of BASE_PREFIX_BRIDGES) {
      if (key.startsWith(zhPref)) {
        const inner = this.itemsByZh.get(key.slice(zhPref.length).trim());
        if (inner !== undefined) {
          const composed = `${enPref}${inner}`;
          if (this.validPoe2Bases.size === 0 || this.validPoe2Bases.has(composed)) {
            return { translated: composed, matched: true };
          }
          return { translated: inner, matched: true };
        }
      }
    }
    const uFallback = this.uniquesByZh.get(key);
    if (uFallback !== undefined) {
      return { translated: uFallback, matched: true };
    }
    return { translated: cleaned, matched: false };
  }

  translateGem(
    rawName: string,
    isSupport: boolean,
    options?: TranslateGemOptions | undefined,
  ): GemResolution {
    const cleaned = cleanWeGameText(rawName);
    if (cleaned.length === 0) {
      return {
        candidate: null,
        ambiguous: false,
        warning: "Empty gem name in WeGame skills payload.",
      };
    }
    let cands =
      this.gemsByKey.get(this.gemKey(cleaned, isSupport)) ??
      this.gemsByKey.get(this.gemKey(normWeGameKey(cleaned), isSupport)) ??
      [];
    if (cands.length === 0) {
      const alias = ownValue(POE1_ZH_TO_POE2_ALIAS, normWeGameKey(cleaned));
      if (alias !== undefined) {
        cands = this.gemsByKey.get(this.gemKey(alias[0], isSupport)) ?? [];
      }
    }
    if (cands.length === 0) {
      return {
        candidate: null,
        ambiguous: false,
        warning: `Unknown gem (${isSupport ? "support" : "active"}): ${cleaned}`,
      };
    }

    const preferItemGranted = options?.preferItemGranted === true;
    const bySkill = new Map<string, GemCandidate>();
    for (const c of cands) {
      const prev = bySkill.get(c.skillId);
      const replace =
        prev === undefined ||
        (preferItemGranted
          ? !prev.isItemGranted && c.isItemGranted
          : prev.isItemGranted && !c.isItemGranted);
      if (replace) {
        bySkill.set(c.skillId, c);
      }
    }
    let unique = [...bySkill.values()];
    if (unique.length > 1) {
      const preferred = unique.filter((c) =>
        preferItemGranted ? c.isItemGranted : !c.isItemGranted,
      );
      if (preferred.length > 0) {
        unique = preferred;
      }
    }
    const chosen = unique[0];
    if (unique.length === 1 && chosen !== undefined) {
      return { candidate: chosen, ambiguous: false, warning: null };
    }
    return {
      candidate: null,
      ambiguous: true,
      warning: `Ambiguous gem (${isSupport ? "support" : "active"}): ${cleaned} -> [${unique.map((c) => c.skillId).join(", ")}]`,
    };
  }

  private translateSpecificSkillLevel(foldedKey: string): string | null {
    const mAfter = SKILL_LEVEL_AFTER_RE.exec(foldedKey);
    const mBefore = mAfter === null ? SKILL_LEVEL_BEFORE_RE.exec(foldedKey) : null;
    const rawSkill = mAfter?.[1] ?? mBefore?.[2];
    const rawDelta = mAfter?.[2] ?? mBefore?.[1];
    if (rawSkill === undefined || rawDelta === undefined) {
      return null;
    }
    const skillName = rawSkill.trim();
    if (skillName.length === 0) {
      return null;
    }
    const active = this.translateGem(skillName, false);
    if (active.candidate !== null) {
      return `${signVal(rawDelta)} to Level of all ${active.candidate.name} Skills`;
    }
    const sup = this.translateGem(skillName, true);
    if (sup.candidate !== null) {
      return `${signVal(rawDelta)} to Level of all ${sup.candidate.name} Skills`;
    }
    return null;
  }

  translateStatLine(rawLine: string): { readonly translated: string; readonly matched: boolean } {
    const { tags, body } = splitLeadingModTags(rawLine);
    const cleaned = cleanWeGameText(body);
    if (cleaned.length === 0) {
      return { translated: tags, matched: true };
    }
    if (!HAS_CJK_RE.test(cleaned)) {
      return { translated: `${tags}${cleaned}`, matched: true };
    }
    const key = normWeGameKey(cleaned);
    const exact = this.statsExact.get(key);
    if (exact !== undefined) {
      return { translated: `${tags}${exact}`, matched: true };
    }
    const patternHit = matchBuiltinStatPattern(key);
    if (patternHit !== null) {
      return { translated: `${tags}${patternHit}`, matched: true };
    }
    const tmplHit = this.statTemplates.translate(key);
    if (tmplHit !== null) {
      return { translated: `${tags}${tmplHit}`, matched: true };
    }
    const gemLevelHit = this.translateSpecificSkillLevel(key);
    if (gemLevelHit !== null) {
      return { translated: `${tags}${gemLevelHit}`, matched: true };
    }
    return { translated: `${tags}${cleaned}`, matched: false };
  }

  formatQualityLine(rawName: string, rawVal: string): string | null {
    const name = cleanWeGameText(rawName)
      .trim()
      .replace(/[:：]+$/, "")
      .trim();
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
}
